// This recorder uses the original permissioned microphone track. It is
// independent of Web Audio callbacks. Only decoded PCM leaves the browser.
export function nativeMic(stream: MediaStream) {
  if (typeof MediaRecorder === 'undefined' || typeof OfflineAudioContext === 'undefined') return
  const maxSize = 2 * 1024 * 1024
  const chunks: Blob[] = []
  let bytes = 0,
    cancelled = false
  try {
    const recorder = new MediaRecorder(stream, { audioBitsPerSecond: 96000 })
    let done!: () => void
    const stopped = new Promise<void>((resolve) => {
      done = resolve
    })
    function stop() {
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop()
        } catch {
          done()
        }
      }
    }
    function discard() {
      cancelled = true
      chunks.length = 0
      stop()
      done()
    }
    recorder.ondataavailable = ({ data }) => {
      if (cancelled || !data.size) return
      bytes += data.size
      if (bytes > maxSize) return discard()
      chunks.push(data)
    }
    recorder.onerror = discard
    recorder.onstop = done
    recorder.start(800)
    let decoder: OfflineAudioContext | undefined
    async function decode() {
      if (cancelled || !chunks.length) return
      const blob = new Blob(chunks, { type: recorder.mimeType })
      try {
        // Some containers are playable only once the final chunk arrives.
        decoder ??= new OfflineAudioContext(1, 1, 16000)
        const samples = await decoder.decodeAudioData(await blob.arrayBuffer())
        if (!cancelled && samples.numberOfChannels && samples.sampleRate === 16000)
          return samples.getChannelData(0).slice(0, 640000)
      } catch {
        return
      }
    }
    return {
      discard,
      available: () => !cancelled,
      decode,
      async finish() {
        stop()
        await stopped
        const result = await decode()
        discard()
        return result
      },
    }
  } catch {
    return
  }
}

// Measure actual decoded samples, never wall time during an interruption.
export function recordingActivity(samples: Float32Array) {
  let voice = 0,
    quiet = 0,
    peak = 0
  for (let i = 0; i + 320 <= samples.length; i += 320) {
    let sum = 0
    for (let j = i; j < i + 320; j++) sum += samples[j] * samples[j]
    const rms = Math.sqrt(sum / 320)
    if (rms > 0.009) {
      voice += 320
      quiet = 0
    } else quiet += 320
    if (i + 4800 >= samples.length) peak = Math.max(peak, rms)
  }
  return { speech: voice >= 2240, complete: voice >= 2880 && quiet >= 18400, peak }
}
