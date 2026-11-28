/** Host-level smoke test: apply the plugin with a stub context and transcribe a WAV. */
import { readFileSync } from 'node:fs'
import { apply } from '../index.js'

const [modelDirectory, wavPath, language = 'ru'] = process.argv.slice(2)
if (modelDirectory === undefined || wavPath === undefined) {
  console.error('usage: node plugin-smoke.mjs <model-directory> <wav-file> [language]')
  process.exit(2)
}

const registrations = []
const disposers = []
const ctx = {
  effect: (factory) => {
    const dispose = factory()
    disposers.push(dispose)
    return () => {}
  },
  speechToText: {
    register: (provider) => {
      registrations.push(provider)
      return async () => {}
    },
  },
}

apply(ctx, { modelDirectory, threads: 4, idleTimeoutMs: 0 })
const provider = registrations[0]
console.log('info:', JSON.stringify({ id: provider.info.id, name: provider.info.name, languages: provider.info.languages }))
console.log('preparation:', JSON.stringify(provider.preparation.snapshot()))

const audio = new Uint8Array(readFileSync(wavPath))
const started = Date.now()
const result = await provider.transcribe({ audio, language }, new AbortController().signal)
console.log('text:', JSON.stringify(result.text))
console.log('audio-seconds:', result.audioSeconds, 'inference-seconds:', result.inferenceSeconds, 'wall-ms:', Date.now() - started)
for (const dispose of disposers.reverse()) await dispose()

