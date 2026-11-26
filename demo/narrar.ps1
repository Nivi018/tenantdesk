param([string]$Material = (Join-Path $PSScriptRoot 'material'))

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice = $speaker.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like 'es-*' } | Select-Object -First 1
if (!$voice) { throw 'Instala una voz de Windows en español o genera los WAV por otro medio.' }
$speaker.SelectVoice($voice.VoiceInfo.Name)
$speaker.Rate = -1
$chapters = Get-Content (Join-Path $Material 'capitulos.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$stripe = Join-Path $Material 'capitulos-stripe.json'
if (Test-Path $stripe) {
  $extra = Get-Content $stripe -Raw -Encoding UTF8 | ConvertFrom-Json
  $chapters += $extra
}
try {
  for ($i=0; $i -lt $chapters.Count; $i++) {
    $file = Join-Path $Material ("voz-{0:00}.wav" -f ($i + 1))
    $speaker.SetOutputToWaveFile($file)
    $speaker.Speak([string]$chapters[$i].voice)
    $speaker.SetOutputToNull()
  }
} finally {
  $speaker.Dispose()
}
