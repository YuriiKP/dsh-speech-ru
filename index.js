/** Local Russian speech recognition: GigaAM or Whisper models served by sherpa-onnx. */
import { isAbsolute } from 'node:path'
import { SpeechWorker } from './worker-client.js'

export const name = 'speech-ru'
export const inject = ['speechToText']

const DEFAULT_PROVIDER = 'speech-ru'

/**
 * Register every configured local recognizer; the first entry is the default one.
 * @param ctx - Host context providing the speech registry.
 * @param config - provider list with model directories, plus CPU and idle limits.
 */
export function apply(ctx, config = {}) {
  const providers = normalizeProviders(config)
  const threads = Number.isInteger(config.threads) && config.threads > 0 ? config.threads : 4
  const idleTimeoutMs = Number.isInteger(config.idleTimeoutMs) && config.idleTimeoutMs >= 0 ? config.idleTimeoutMs : 600_000
  const workers = providers.map((provider) => new SpeechWorker({
    modelDirectory: provider.modelDirectory,
    language: provider.language ?? config.language ?? 'ru',
    threads,
    idleTimeoutMs,
  }))
  ctx.effect(() => {
    const unregister = providers.map((provider, index) => ctx.speechToText.register({
      info: {
        id: provider.id,
        name: provider.name,
        location: 'host-local',
        languages: provider.languages ?? ['ru', 'auto', 'en'],
        setupEstimate: {
          recommendedDiskBytes: 700_000_000,
          expectedMemoryBytes: 2_000_000_000,
          minimumMinutes: 0,
          maximumMinutes: 3,
        },
      },
      preparation: workers[index].preparation,
      transcribe: async (input, signal) => await workers[index].transcribe(input, signal),
    }))
    for (const worker of workers) worker.inspect()
    return async () => {
      const removing = unregister.map((dispose) => dispose())
      await Promise.all(workers.map((worker) => worker.dispose()))
      await Promise.all(removing)
    }
  })
}

/**
 * Accept either a single flat provider or an explicit `providers` list.
 * @param config - row configuration.
 * @returns validated providers with absolute model directories.
 */
function normalizeProviders(config) {
  const raw = Array.isArray(config.providers) && config.providers.length > 0
    ? config.providers
    : [{ id: config.providerId ?? DEFAULT_PROVIDER, name: config.providerName, modelDirectory: config.modelDirectory }]
  return raw.map((entry, index) => {
    const modelDirectory = entry?.modelDirectory
    if (typeof modelDirectory !== 'string' || modelDirectory.length === 0 || !isAbsolute(modelDirectory)) {
      throw new Error(`dsh-speech-ru: providers[${index}].modelDirectory must be an absolute path, received ${String(modelDirectory)}`)
    }
    return {
      id: entry.id ?? (index === 0 ? DEFAULT_PROVIDER : `${DEFAULT_PROVIDER}-${index + 1}`),
      name: entry.name ?? (index === 0 ? 'Local speech (RU)' : `Local speech (RU) ${index + 1}`),
      modelDirectory,
      language: entry.language,
      languages: Array.isArray(entry.languages) && entry.languages.length > 0 ? entry.languages : undefined,
    }
  })
}

