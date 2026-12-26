// Neither the browser video encoder nor offline dictation needs credentials,
// proxy configuration, runtime hooks or arbitrary Python environment settings.
export function mediaProcessEnv(tool: 'ffmpeg' | 'speech'): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  const names = ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LD_LIBRARY_PATH']
  if (tool === 'speech')
    names.push('USERPROFILE', 'HOME', 'LOCALAPPDATA', 'APPDATA', 'HF_HOME', 'HF_HUB_CACHE', 'XDG_CACHE_HOME')
  for (const key of names) if (process.env[key]) env[key] = process.env[key]
  return env
}
