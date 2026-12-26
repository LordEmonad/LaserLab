# Voice input and local neural voices

Open the microphone beside Send or press **Alt+V**. For spoken replies, choose **Live**, set **Speech language** to English, then open **Device voice**. If the neural engine is installed, select **Heart**, **Michael** or **Emma**. Tap **Test speaker** on the device where you want to hear replies.

Installations can include optional preview clips for instant playback. Without a clip, **Test speaker** synthesizes the greeting locally with the selected PC voice. Testing a PC voice uses no provider credits. A bundled greeting verifies playback only. The [local engine test](#optional-installation-on-a-new-windows-host) checks synthesis.

If a preview is silent, check the device’s audio route and tap **No sound? Try alternate player** when available. This uses Web Audio. **Try standard player** switches back. The browser remembers the PC voice and player preference when local storage is available.

| Voice   | Accent           | Local preset |
| ------- | ---------------- | ------------ |
| Heart   | American English | `af_heart`   |
| Michael | American English | `am_michael` |
| Emma    | British English  | `bf_emma`    |

LaserLab uses the Windows host CPU to turn short phrases into 24 kHz mono WAV audio. The on-device model is [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) with Apache 2.0 weights. The [Kokoro ONNX runner](https://github.com/thewh1teagle/kokoro-onnx) uses the MIT license. Voice presets and model weights come from the [v1.0 assets](https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0). Third-party packages and their dependencies keep their original licenses.

Starting Live asks the PC to load the selected local speech engines while you speak. This warm-up request contains no text or recording. Testing a bundled preview also prepares the selected neural voice. On a busy PC the first phrase can take longer. The worker gets separate time limits for loading and speaking.

While a neural reply plays, LaserLab can prepare one more complete phrase on the PC. Interrupting playback cancels that pending phrase. The private workers close after two idle minutes. Audio returns through the authenticated workspace. Local speech processing uses no GPU or model credits. Live chat turns can still incur charges with your selected provider.

## Choose a microphone

Speech input is independent of the selected voice. **Dictate** lets you edit words before adding them to your message. **Live** sends ordinary questions after a pause and can include eligible source from a connected project. Tool requests can open a review in chat. Check the transcript before approving anything. **Replay reply** plays the latest eligible live reply with the microphone off.

**Browser speech** may process audio online. For local English recognition, select **Microphone · Whisper on PC** when available. The browser sends up to 40 seconds of audio per turn to the host. LaserLab processes it in memory. Sent text can remain in chat history. On a phone use the [private HTTPS workspace](Phone.md#voice-and-playback), grant microphone access there and keep the tab in front.

If the phone briefly loses microphone access while switching from playback, LaserLab can retry once before any audio arrives. A permission refusal, pause or backgrounded tab stops capture. If speech playback pauses unexpectedly, Web Audio tries to resume once in the foreground. Use **Replay reply** to hear a completed turn without sending it again.

### Optional Whisper setup on Windows

From the LaserLab folder, use Python 3.10 or 3.11 to create a separate environment. Check `python --version` first. The last setup command downloads the English model to the current user's Hugging Face cache. Run LaserLab under the same account with the same cache settings. Transcription uses the cached model offline.

```powershell
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath '.data/speech') { throw 'Inspect the existing speech environment first.' }
python -m venv .data/speech
if ($LASTEXITCODE -ne 0) { throw 'Speech environment creation failed.' }
$python = '.\.data\speech\Scripts\python.exe'
& $python -m pip install faster-whisper==1.2.1
if ($LASTEXITCODE -ne 0) { throw 'Whisper installation failed.' }
& $python -c "from faster_whisper import WhisperModel; WhisperModel('base.en', device='cpu', compute_type='int8')"
if ($LASTEXITCODE -ne 0) { throw 'Whisper model setup failed.' }
```

Reopen the voice panel, choose English and try **Dictate**. If both recognizers are available, check **Speech input** before speaking. If you only see browser speech, verify the environment and model cache. Installing Whisper alone does not add neural reply voices.

## Optional installation on a new Windows host

Existing installations with working neural voices need no action. For a new installation, complete [local setup](Setup.md) first. Install Python 3.11 and uv, then open PowerShell in the LaserLab folder. The model and voice downloads total about 121 MB. This uses its own environment, separate from transcription and rendering.

```powershell
$ErrorActionPreference = 'Stop'
$folder = Join-Path (Get-Location) '.data/neural-voice'
if (Test-Path -LiteralPath $folder) { throw 'An installation is already present. Inspect it before continuing.' }
New-Item -ItemType Directory -Path $folder | Out-Null
uv venv --python 3.11 .data/neural-voice/venv
if ($LASTEXITCODE -ne 0) { throw 'Environment creation failed.' }
uv pip install --no-config --python .data/neural-voice/venv/Scripts/python.exe --only-binary=:all: kokoro-onnx==0.5.0 onnxruntime==1.32.0 numpy==2.4.6 phonemizer-fork==3.3.2 espeakng-loader==0.2.4
if ($LASTEXITCODE -ne 0) { throw 'Voice package installation failed.' }
$assets = @{
  'kokoro-v1.0.int8.onnx' = '6E742170D309016E5891A994E1CE1559C702A2CCD0075E67EF7157974F6406CB'
  'voices-v1.0.bin' = 'BCA610B8308E8D99F32E6FE4197E7EC01679264EFED0CAC9140FE9C29F1FBF7D'
}
foreach ($name in $assets.Keys) {
  $target = Join-Path $folder $name
  Invoke-WebRequest -Uri "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/$name" -OutFile $target
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash -ne $assets[$name]) {
    throw "Voice file differs from the tested version. Check $name."
  }
}
node --import tsx --test tests/neuralVoice.test.ts
if ($LASTEXITCODE -ne 0) { throw 'Check the neural voice test results.' }
```

These SHA-256 pins identify the two downloaded files used for verification. The worker checks them again before loading the model. The private environment and assets stay under `.data`. They are excluded from source exports.

Confirm the worker test ran and passed. A skipped test leaves synthesis unverified. Restart LaserLab when no tasks are running. Reopen the voice panel and try **Test speaker**. If the voice options are missing, verify the two files, the environment and the English language setting. On a host with only system voices available, select a working browser voice or the Windows voice.

## Verification boundaries

The local-engine test exercises three real voices when the optional environment is present and test mode is off. With `LASERLAB_TEST=1`, the worker is disabled to keep synthetic app tests isolated. Voice synthesis can mispronounce unusual names, code or long numbers. Extremely long phonetic expansions are rejected before inference. A device's audio route and microphone permissions still require a handset test.
