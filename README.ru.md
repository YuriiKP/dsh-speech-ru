# dsh-speech-ru

Локальное распознавание русской речи для голосового ввода [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

В поставке DSH есть только один распознаватель — SenseVoice с языками
`auto, zh, en, yue, ja, ko`. Русского среди них нет, поэтому кнопка микрофона
либо отказывает в языке, либо выдаёт бессмыслицу. Этот бандл регистрирует
русскоязычный распознаватель для той же кнопки — на
[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) и локальной модели.

Без облака, ключей и аккаунтов: аудио распознаётся на CPU хоста и никуда не уходит.

English version: [README.md](README.md).

## Возможности

- **GigaAM v3 CTC с пунктуацией** (рекомендуется): русская ASR-модель от Сбера,
  точна на обычной речи и быстра — около секунды CPU на 10 секунд аудио.
- **Поддержка Whisper**: многоязычные `small`/`turbo`/`medium` — полезно, когда
  фраза смешивает русский с английскими терминами.
- **Несколько распознавателей одновременно**: каждый элемент `providers`
  появляется в деталях Voice input, переключение — без правки файлов.
- **Инференс в отдельном процессе**: декодирование не блокирует агента, модель
  выгружается после простоя и просыпается на следующей записи.
- **Понятные состояния**: `checking` / `loading` / `ready` / `standby` отдаются
  в штатный диалог подготовки, поэтому микрофон недоступен, пока модель не готова.

## Требования

- DeepSeek Harness `0.2.2` или новее с включённым бандлом голосового ввода
  (**Plugins** → Voice input).
- Windows x64, macOS x64/arm64 или Linux x64/arm64: у `sherpa-onnx` готовые
  бинарники, компилятор не нужен.
- ~215 МБ на диске для GigaAM (Whisper-варианты: 300 МБ – 1.5 ГБ).
- Микрофон, который может открыть окно DSH (HTTPS или loopback и разрешение ОС).

## Установка

1. Склонируйте репозиторий в постоянный каталог — профиль DSH ссылается на
   каталог, поэтому переносить или удалять его нельзя:

   ```bash
   git clone https://github.com/YuriiKP/dsh-speech-ru.git
   cd dsh-speech-ru
   pnpm install --prod
   ```

2. Скачайте модель и распакуйте её в `speech-to-text/<имя>` внутри домашнего
   каталога DSH (`~/.dsh`, на Windows `%USERPROFILE%\.dsh`):

   ```powershell
   $dir = "$env:USERPROFILE\.dsh\speech-to-text"
   New-Item -ItemType Directory -Force -Path $dir | Out-Null
   curl.exe -L -o "$dir\gigaam.tar.bz2" `
     https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-ctc-punct-giga-am-v3-russian-2025-12-16.tar.bz2
   tar -xjf "$dir\gigaam.tar.bz2" -C $dir
   Rename-Item "$dir\sherpa-onnx-nemo-ctc-punct-giga-am-v3-russian-2025-12-16" "$dir\gigaam-v3"
   ```

   ```bash
   dir="$HOME/.dsh/speech-to-text"
   mkdir -p "$dir"
   curl -L -o "$dir/gigaam.tar.bz2" \
     https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-ctc-punct-giga-am-v3-russian-2025-12-16.tar.bz2
   tar -xjf "$dir/gigaam.tar.bz2" -C "$dir"
   mv "$dir/sherpa-onnx-nemo-ctc-punct-giga-am-v3-russian-2025-12-16" "$dir/gigaam-v3"
   ```

3. Установите бандл: **Plugins** → **Add plugin** → каталог клона. Из сессии
   агента то же самое делает `plugin_manager` с `action: install_bundle` и
   абсолютным путём в `target`.
4. Перезапустите приложение один раз, чтобы собралась новая генерация модуля
   и патч профиля.
5. **Plugins** → детали Voice input: провайдер **GigaAM v3 (RU)** и язык `ru`
   выбраны по умолчанию. Нажмите микрофон между выбором модели и Send,
   говорите, затем Stop — текст окажется в поле ввода.

## Модели

| Модель | Размер | Зачем |
|---|---|---|
| `sherpa-onnx-nemo-ctc-punct-giga-am-v3` | 215 МБ | рекомендуется: русский, пунктуация и регистр |
| `sherpa-onnx-nemo-ctc-giga-am-v3` | 214 МБ | та же акустика без пунктуации |
| `sherpa-onnx-whisper-small` | 357 МБ (int8) | многоязычная, держит английские термины |
| `sherpa-onnx-whisper-turbo` | архив ~560 МБ | сильнее многоязычная, медленнее на CPU |
| `sherpa-onnx-whisper-medium` | архив ~1.8 ГБ | лучшее качество Whisper, тяжёлая для CPU |

Всё лежит в [релизах моделей sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models)
(тег `asr-models`). Плагин находит файлы сам:

- NeMo CTC (GigaAM): любой `*.onnx` плюс `tokens.txt`, предпочитает `*.int8.onnx`;
- Whisper: `*-encoder*.onnx` плюс `*-decoder*.onnx` плюс `*-tokens.txt`,
  предпочитает int8-пару.

Поэтому другая модель Whisper — это только новый каталог в `modelDirectory`,
без правки кода.

## Конфигурация

В комплекте идёт [cordis.patch.yml](cordis.patch.yml), который профиль DSH может
переопределить. Расширенная строка:

```yaml
- id: speech-ru
  name: dsh-speech-ru
  config:
    providers:
      - id: gigaam-ru
        name: GigaAM v3 (RU)
        modelDirectory: !!js dshHomePath('speech-to-text', 'gigaam-v3')
      - id: whisper-ru
        name: Whisper (RU)
        modelDirectory: !!js dshHomePath('speech-to-text', 'whisper-small')
        language: ru
    threads: 4
    idleTimeoutMs: 600000
```

| Поле | По умолчанию | Смысл |
|---|---|---|
| `providers[].id` | `gigaam-ru` | Идентификатор провайдера в сервисе речи и в сохранённом выборе. |
| `providers[].name` | `GigaAM v3 (RU)` | Подпись в деталях Voice input. |
| `providers[].modelDirectory` | — | Абсолютный каталог с файлами модели. `!!js dshHomePath(...)` собирает путь от домашнего каталога DSH, поэтому конфиг переносим между машинами. |
| `providers[].language` | `ru` | Язык для Whisper-моделей; GigaAM его игнорирует. |
| `providers[].languages` | `ru, auto, en` | Допустимые подсказки языка в выпадающем списке. |
| `threads` | `4` | Потоки CPU для нативного декодера. |
| `idleTimeoutMs` | `600000` | Через сколько выгрузить модель после простоя; `0` — держать всегда. |

Строка `speech-to-text` тоже перекрывается, чтобы первый провайдер стал основным:

```yaml
- id: speech-to-text
  config:
    defaultProvider: gigaam-ru
    language: ru
```

## Как это устроено

Клиент записывает звук через `MediaRecorder`, приводит его к каноническому
16 кГц моно PCM16 WAV и отдаёт Remote-у `speech`. Тот находит провайдера в
`ctx.speechToText` и вызывает `transcribe()`.

`dsh-speech-ru` регистрирует такого провайдера. Каждый экземпляр запускает
небольшой Node-воркер (`worker.mjs`) с нативным распознавателем, отправляет ему
WAV в base64 через stdin и получает текст одной JSON-строкой. Отсюда два
следствия: декодирование не блокирует агентский цикл, а отмена — это просто
убийство воркера.

Состояния подготовки соответствуют контракту сервиса (`check` → `load` → ready),
поэтому штатный интерфейс показывает прогресс и не даёт писать в пустоту.

## Проверка

В репозитории два офлайн-харнесса, микрофон им не нужен:

```bash
# одна модель, один файл
node test/transcribe.mjs <каталог-модели> <audio.wav> ru

# весь плагин: apply() со стаб-контекстом, затем распознавание
node test/plugin-smoke.mjs <каталог-модели> <audio.wav> ru
```

Оба печатают текст, длительность аудио и время инференса.

## Если что-то не работает

- **Микрофон неактивен / «Setup failed»** — неверный путь к модели или неполный
  набор файлов. Проверьте, что в `modelDirectory` есть `model.int8.onnx`
  (или пара `*-encoder*.onnx`) и `tokens.txt`; состояние провайдера видно в
  деталях Voice input.
- **Запись не начинается** — устройство захвата занято другим приложением
  (игры и виртуальные аудиодрайверы — обычные виновники), либо выбран
  виртуальный микрофон, который не открывается через `getUserMedia`. Выберите
  физический вход в деталях Voice input.
- **Распознаётся бессмыслица** — выбран SenseVoice. Укажите `GigaAM v3 (RU)`;
  язык должен быть `ru`.
- **`DeepSeek Harness.exe : error: profile … is managed exclusively`** — профиль
  десктопа нельзя инспектировать через CLI `dsh`; плагины ставятся через приложение.

## Ограничения

- Распознаётся запись целиком: нет потоковых субтитров, частичных результатов,
  wake word и синтеза речи.
- Только CPU; `provider: cpu` выбран осознанно ради переносимости.
- Пунктуация и регистр зависят от модели: у вариантов без punct их нет.
- GigaAM понимает только русский. Если в диктовке много английских
  идентификаторов, Whisper `turbo` может прочитать их лучше — но заметно медленнее.

## Лицензия

Код плагина: MIT — см. [LICENSE](LICENSE).

Лицензии моделей и рантайма отдельные: GigaAM — MIT (Сбер / Salute Developers),
Whisper — MIT (OpenAI), sherpa-onnx и его бинарники — Apache-2.0. Скачивая
модель, вы принимаете её лицензию.
