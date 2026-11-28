/**
 * One serialized native recognizer (Whisper pair or NeMo CTC model).
 *
 * Protocol: argv[2] carries JSON `{ kind, tokens, encoder?, decoder?, model?, language, threads }`;
 * stdin accepts one JSON job per line `{ id, audio: base64 WAV, language }`; stdout answers with
 * `{ type: 'ready' }` once, then one `{ id, ok, text, audioSeconds, inferenceSeconds }` per job.
 */
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline'

const require = createRequire(import.meta.url)

/**
 * Read format facts and PCM samples from a canonical 16 kHz mono PCM16 WAV file.
 * @param bytes - complete RIFF/WAVE payload.
 * @returns float samples in [-1, 1] and the audio duration.
 */
export function decodeWav(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (offset) => String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3))
  if (bytes.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Audio is not a RIFF/WAVE recording')
  let offset = 12
  let format
  let data
  while (offset + 8 <= bytes.byteLength) {
    const id = tag(offset)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (id === 'fmt ') {
      format = {
        code: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bits: view.getUint16(body + 14, true),
      }
    } else if (id === 'data') {
      data = { start: body, length: Math.min(size, bytes.byteLength - body) }
      break
    }
    offset = body + size + (size % 2)
  }
  if (format === undefined || data === undefined) throw new Error('Audio has no fmt or data chunk')
  if (format.code !== 1 || format.channels !== 1 || format.sampleRate !== 16000 || format.bits !== 16) {
    throw new Error(`Audio must be 16 kHz mono PCM16, received ${format.sampleRate} Hz / ${format.channels} ch / ${format.bits} bit / format ${format.code}`)
  }
  const length = Math.floor(data.length / 2)
  const samples = new Float32Array(length)
  for (let index = 0; index < length; index += 1) samples[index] = view.getInt16(data.start + index * 2, true) / 32768
  return { samples, audioSeconds: length / format.sampleRate }
}

/** Build the sherpa-onnx recognizer configuration for one model directory. */
function recognizerConfig(config, language) {
  const common = { featConfig: { sampleRate: 16000, featureDim: 80 }, decodingMethod: 'greedy_search' }
  if (config.kind === 'nemo-ctc') {
    return {
      ...common,
      modelConfig: { nemoCtc: { model: config.model }, tokens: config.tokens, numThreads: config.threads, provider: 'cpu', debug: 0 },
    }
  }
  return {
    ...common,
    modelConfig: {
      whisper: { encoder: config.encoder, decoder: config.decoder, language, task: 'transcribe', tailPaddings: -1 },
      tokens: config.tokens,
      numThreads: config.threads,
      provider: 'cpu',
      debug: 0,
    },
  }
}

function main() {
  const config = JSON.parse(process.argv[2] ?? '{}')
  const sherpa = require('sherpa-onnx-node')
  let language = config.kind === 'nemo-ctc' ? '' : typeof config.language === 'string' ? config.language : ''
  let recognizer = new sherpa.OfflineRecognizer(recognizerConfig(config, language))
  process.stdout.write(`${JSON.stringify({ type: 'ready' })}\n`)

  const lines = createInterface({ input: process.stdin })
  lines.on('line', (line) => {
    let job
    try {
      job = JSON.parse(line)
      const audio = Buffer.from(job.audio, 'base64')
      const { samples, audioSeconds } = decodeWav(audio)
      const requested = typeof job.language === 'string' && config.kind !== 'nemo-ctc' ? job.language : language
      if (requested !== language) {
        // Whisper pins the language at model load; a switch rebuilds the recognizer instead of
        // relying on setConfig, which the binding does not guarantee for this model family.
        recognizer = new sherpa.OfflineRecognizer(recognizerConfig(config, requested))
        language = requested
      }
      const started = performance.now()
      const stream = recognizer.createStream()
      stream.acceptWaveform({ sampleRate: 16000, samples })
      recognizer.decode(stream)
      const text = recognizer.getResult(stream).text.trim()
      process.stdout.write(`${JSON.stringify({
        id: job.id,
        ok: true,
        text,
        audioSeconds,
        inferenceSeconds: (performance.now() - started) / 1000,
      })}\n`)
    } catch (error) {
      process.stdout.write(`${JSON.stringify({
        id: job?.id ?? null,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })}\n`)
    }
  })
}

main()
