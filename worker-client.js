/** Managed local speech worker: model discovery, preparation states, and one serialized job queue. */
import { spawn } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

const workerPath = fileURLToPath(new URL('./worker.mjs', import.meta.url))

/**
 * Resolve the recognizer files inside one model directory.
 *
 * A Whisper pair is `*-encoder*.onnx` + `*-decoder*.onnx` + `*-tokens.txt`; anything else with a
 * single `.onnx` model and tokens is treated as a NeMo CTC model (GigaAM and similar).
 * @param directory - absolute model directory.
 * @returns the model kind with absolute file paths, preferring int8 weights.
 */
export function resolveModelFiles(directory) {
  let entries
  try {
    entries = readdirSync(directory)
  } catch (error) {
    throw new Error(`dsh-speech-ru: cannot read model directory ${directory}: ${error.message}`)
  }
  const encoders = entries.filter((name) => /-encoder(\.[^.]+)?\.onnx$/.test(name))
  if (encoders.length > 0) {
    const pick = (suffix) => encoders.find((name) => name.endsWith(`-encoder${suffix}.onnx`))
    const encoder = pick('.int8') ?? pick('')
    if (encoder === undefined) throw new Error(`dsh-speech-ru: no encoder model in ${directory}`)
    const prefix = encoder.slice(0, encoder.indexOf('-encoder'))
    const decoder = entries.find((name) => name === `${prefix}-decoder.int8.onnx`) ?? entries.find((name) => name === `${prefix}-decoder.onnx`)
    const tokens = entries.find((name) => name === `${prefix}-tokens.txt`)
    if (decoder === undefined || tokens === undefined) {
      throw new Error(`dsh-speech-ru: incomplete Whisper model in ${directory} (need ${prefix}-decoder*.onnx and ${prefix}-tokens.txt)`)
    }
    return { kind: 'whisper', encoder: join(directory, encoder), decoder: join(directory, decoder), tokens: join(directory, tokens) }
  }
  const models = entries.filter((name) => name.endsWith('.onnx'))
  if (models.length === 0) throw new Error(`dsh-speech-ru: no ONNX model in ${directory}`)
  const model = models.find((name) => name.endsWith('.int8.onnx')) ?? models.find((name) => name === 'model.onnx') ?? models[0]
  const tokens = entries.find((name) => name === 'tokens.txt') ?? entries.find((name) => name.endsWith('-tokens.txt'))
  if (tokens === undefined) throw new Error(`dsh-speech-ru: no tokens.txt in ${directory}`)
  return { kind: 'nemo-ctc', model: join(directory, model), tokens: join(directory, tokens) }
}

/** Serialize one native recognizer behind an explicit preparation state. */
export class SpeechWorker {
  #modelDirectory
  #language
  #threads
  #idleTimeoutMs
  #state = { phase: 'unprepared' }
  #listeners = new Set()
  #child
  #ready
  #chain = Promise.resolve()
  #pending
  #sequence = 0
  #idleTimer
  #stderr = []

  /**
   * @param options - model directory, default language, CPU thread count, and idle shutdown delay.
   */
  constructor({ modelDirectory, language, threads, idleTimeoutMs }) {
    this.#modelDirectory = modelDirectory
    this.#language = language
    this.#threads = threads
    this.#idleTimeoutMs = idleTimeoutMs
    this.preparation = {
      snapshot: () => this.#state,
      subscribe: (listener) => {
        this.#listeners.add(listener)
        return () => { this.#listeners.delete(listener) }
      },
      prepare: () => { void this.#prepare().catch(() => {}) },
      cancel: () => this.#cancel(),
    }
  }

  #publish(state) {
    this.#state = state
    for (const listener of this.#listeners) listener()
  }

  /** Report whether the model files exist without loading them or starting the worker. */
  inspect() {
    if (this.#state.phase !== 'unprepared') return
    try {
      resolveModelFiles(this.#modelDirectory)
      this.#publish({ phase: 'standby' })
    } catch (error) {
      this.#publish({ phase: 'failed', message: error.message, step: 'check' })
    }
  }

  async #prepare() {
    this.#clearIdle()
    if (this.#state.phase === 'ready' || this.#state.phase === 'standby') return
    this.#publish({ phase: 'checking', step: 'check', startedAt: Date.now() })
    try {
      resolveModelFiles(this.#modelDirectory)
    } catch (error) {
      this.#publish({ phase: 'failed', message: error.message, step: 'check' })
      return
    }
    this.#publish({ phase: 'loading', step: 'load', startedAt: Date.now() })
    try {
      await this.#start()
      this.#publish({ phase: 'ready' })
    } catch (error) {
      this.#publish({ phase: 'failed', message: this.#describe(error), step: 'load' })
    }
  }

  async #cancel() {
    this.#clearIdle()
    await this.#stop()
    this.#publish({ phase: 'cancelled' })
  }

  /**
   * Recognize one complete recording.
   * @param input - canonical 16 kHz mono PCM16 WAV and a language hint.
   * @param signal - caller cancellation; aborts the active native decode.
   * @returns recognized text with measured audio and inference durations.
   */
  async transcribe(input, signal) {
    const run = this.#chain.then(() => this.#run(input, signal))
    this.#chain = run.catch(() => {})
    return await run
  }

  async #run(input, signal) {
    signal.throwIfAborted()
    await this.#start()
    signal.throwIfAborted()
    const result = await this.#request({
      audio: Buffer.from(input.audio.buffer, input.audio.byteOffset, input.audio.byteLength).toString('base64'),
      language: input.language === 'auto' ? '' : input.language,
    }, signal)
    this.#armIdle()
    return {
      text: String(result.text ?? ''),
      audioSeconds: Number(result.audioSeconds ?? 0),
      inferenceSeconds: Number(result.inferenceSeconds ?? 0),
    }
  }

  async #start() {
    if (this.#ready !== undefined) return await this.#ready
    const ready = this.#spawn()
    this.#ready = ready
    try {
      await ready
    } catch (error) {
      this.#ready = undefined
      throw error
    }
  }

  #spawn() {
    const model = resolveModelFiles(this.#modelDirectory)
    const child = spawn(process.execPath, [workerPath, JSON.stringify({ ...model, language: this.#language, threads: this.#threads })], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.#child = child
    this.#stderr = []
    // A vanished worker surfaces through the exit listener; the pipe error itself is noise.
    child.stdin.on('error', () => {})
    child.stderr.on('data', (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) if (line.trim().length > 0) this.#stderr.push(line.trim())
      if (this.#stderr.length > 20) this.#stderr.splice(0, this.#stderr.length - 20)
    })
    const ready = new Promise((resolve, reject) => {
      const lines = createInterface({ input: child.stdout })
      let settled = false
      const fail = (error) => {
        if (settled) return
        settled = true
        reject(error)
      }
      lines.on('line', (line) => {
        const message = parseLine(line)
        if (!settled && message?.type === 'ready') {
          settled = true
          resolve(message)
          return
        }
        this.#dispatch(message)
      })
      child.once('exit', (code) => fail(new Error(`Speech worker exited (code ${code ?? 'null'})${this.#detail()}`)))
      child.once('error', (error) => fail(error))
    })
    // A later exit only matters while a request is in flight; handled in the exit listener below.
    ready.catch(() => {})
    child.on('exit', () => {
      if (this.#child === child) this.#child = undefined
      this.#ready = undefined
      const pending = this.#pending
      this.#pending = undefined
      pending?.reject(new Error(`Speech worker exited during transcription${this.#detail()}`))
    })
    return ready
  }

  #dispatch(message) {
    const pending = this.#pending
    if (message === undefined || pending === undefined || message.id !== pending.id) return
    this.#pending = undefined
    if (message.ok) pending.resolve(message)
    else pending.reject(new Error(`Speech transcription failed: ${message.error ?? 'unknown error'}`))
  }

  #request(payload, signal) {
    const child = this.#child
    if (child === undefined || child.stdin.destroyed) return Promise.reject(new Error('Speech worker is not running'))
    const id = ++this.#sequence
    return new Promise((resolve, reject) => {
      const settle = (callback) => (value) => {
        signal.removeEventListener('abort', onAbort)
        callback(value)
      }
      const onAbort = () => {
        if (this.#pending?.id === id) this.#pending = undefined
        reject(signal.reason instanceof Error ? signal.reason : new Error('Speech transcription cancelled'))
        void this.#stop()
      }
      if (signal.aborted) { onAbort(); return }
      signal.addEventListener('abort', onAbort, { once: true })
      this.#pending = { id, resolve: settle(resolve), reject: settle(reject) }
      try {
        child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`)
      } catch (error) {
        this.#pending = undefined
        settle(reject)(error)
      }
    })
  }

  #armIdle() {
    this.#clearIdle()
    if (this.#idleTimeoutMs === 0) return
    this.#idleTimer = setTimeout(() => {
      this.#idleTimer = undefined
      if (this.#pending !== undefined) return
      void this.#stop().then(() => this.#publish({ phase: 'standby' }))
    }, this.#idleTimeoutMs)
    this.#idleTimer.unref?.()
  }

  #clearIdle() {
    if (this.#idleTimer !== undefined) clearTimeout(this.#idleTimer)
    this.#idleTimer = undefined
  }

  async #stop() {
    this.#clearIdle()
    const child = this.#child
    this.#child = undefined
    this.#ready = undefined
    if (child === undefined) return
    await new Promise((resolve) => {
      child.once('exit', () => resolve())
      child.stdin.end()
      child.kill()
      const timer = setTimeout(resolve, 2000)
      timer.unref?.()
    })
  }

  /** Release the worker process and all listeners. */
  async dispose() {
    this.#listeners.clear()
    await this.#stop()
  }

  #detail() {
    return this.#stderr.length > 0 ? `: ${this.#stderr.slice(-2).join(' | ')}` : ''
  }

  #describe(error) {
    return `${error instanceof Error ? error.message : String(error)}${this.#detail()}`
  }
}

function parseLine(line) {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

