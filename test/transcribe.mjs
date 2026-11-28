/** Offline harness: transcribe one WAV file through the plugin's worker. */
import { readFileSync } from 'node:fs'
import { SpeechWorker } from '../worker-client.js'

const [modelDirectory, wavPath, language = 'ru'] = process.argv.slice(2)
if (modelDirectory === undefined || wavPath === undefined) {
  console.error('usage: node transcribe.mjs <model-directory> <wav-file> [language]')
  process.exit(2)
}

const worker = new SpeechWorker({ modelDirectory, language, threads: 4, idleTimeoutMs: 0 })
worker.preparation.subscribe(() => console.log('state:', JSON.stringify(worker.preparation.snapshot())))
worker.preparation.prepare()

const audio = new Uint8Array(readFileSync(wavPath))
const started = Date.now()
const result = await worker.transcribe({ audio, language }, new AbortController().signal)
console.log('result:', JSON.stringify(result))
console.log('wall-ms:', Date.now() - started)
await worker.dispose()

