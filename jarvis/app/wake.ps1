param([switch]$TestAudio,[string]$Names,[string[]]$Say=@('hey jarvis','hey jarvis open notepad','open calculator','stop'))
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
$culture=[Globalization.CultureInfo]::GetCultureInfo('en-US')
$engine=[System.Speech.Recognition.SpeechRecognitionEngine]::new($culture)
$spec=Get-Content -Raw (Join-Path $PSScriptRoot 'wake.json') | ConvertFrom-Json
$apps=@()
if($Names -and (Test-Path -LiteralPath $Names)){$apps=@((Get-Content -Raw -LiteralPath $Names | ConvertFrom-Json).apps)}
function Words([string[]]$list){[System.Speech.Recognition.Choices]::new($list)}
function Line($parts){
  $line=[System.Speech.Recognition.GrammarBuilder]::new()
  $line.Culture=$culture
  foreach($part in $parts){if($part -is [string]){$line.Append($part)}else{$line.Append($part)}}
  ,$line
}
# What can follow the wake words: listed phrases, levels, and apps by name.
$listed=[Collections.Generic.List[string]]::new()
foreach($cmd in $spec.commands.PSObject.Properties.Value){foreach($phrase in $cmd){$listed.Add($phrase)}}
$bodies=[Collections.Generic.List[System.Speech.Recognition.GrammarBuilder]]::new()
$bodies.Add((Line @((Words $listed.ToArray()))))
$levels=[string[]](0..20 | ForEach-Object {"$($_*5)"})
$bodies.Add((Line @((Words @('volume','set volume to','brightness','set brightness to')),(Words $levels))))
if($apps.Count){
  # A set of words belongs to one rule only, so each rule gets its own.
  $bodies.Add((Line @((Words @('open','launch','start','close','switch to','go to','minimize','maximize')),(Words ([string[]]$apps)))))
  $bodies.Add((Line @((Words ([string[]]$apps)),(Words @('kholo','khol do','open karo','band karo','band kar do','close karo')))))
}
$wake=[string[]]$spec.wake
$body=$bodies.ToArray()
foreach($rule in @((Line @((Words $wake))),(Line @((Words $wake),[System.Speech.Recognition.Choices]::new($body))),(Line @([System.Speech.Recognition.Choices]::new($body))))){
  $engine.LoadGrammar([System.Speech.Recognition.Grammar]::new($rule))
}
# The wake words, then anything. The words after them are only a guess here;
# the recording of the sentence is what the AI gets.
$free=[System.Speech.Recognition.GrammarBuilder]::new()
$free.Culture=$culture
$free.Append((Words $wake))
$free.AppendDictation()
$ask=[System.Speech.Recognition.Grammar]::new($free)
$ask.Name='ask'
$ask.Priority=-10
$engine.LoadGrammar($ask)
$engine.EndSilenceTimeout=[TimeSpan]::FromMilliseconds(350)
$engine.EndSilenceTimeoutAmbiguous=[TimeSpan]::FromMilliseconds(650)
# What to report for a result, or nothing.
function Judge($r){
  if($null -eq $r){return}
  if($r.Grammar.Name -eq 'ask'){
    # Both wake words must be clear, and something must follow them.
    if($r.Words.Count -ge 4 -and $r.Words[0].Confidence -ge 0.8 -and $r.Words[1].Confidence -ge 0.85){'ASK'}
  }
  # "Hey Jarvis" alone only starts listening, so it may be less certain.
  elseif($wake -contains $r.Text -and $r.Confidence -ge 0.76){'HEARD'}
  # Sure enough to act at 0.85. Between 0.76 and 0.85 Jarvis only asks again.
  elseif($r.Confidence -ge 0.85){'HEARD'}
  elseif($r.Confidence -ge 0.76){'UNSURE'}
}
try {
 if($TestAudio){
   $voice=[System.Speech.Synthesis.SpeechSynthesizer]::new()
   foreach($text in $Say){
    $stream=[IO.MemoryStream]::new()
    $voice.SetOutputToWaveStream($stream)
    $voice.Speak($text)
    $voice.SetOutputToNull()
    $stream.Position=0
    $engine.SetInputToWaveStream($stream)
    $r=$engine.Recognize()
    Write-Output "$text => $(Judge $r) | $($r.Text) $($r.Confidence) $(if($r.Words){$r.Words[0].Confidence}) $(if($r.Words.Count -gt 1){$r.Words[1].Confidence})"
    $engine.SetInputToNull()
    $stream.Dispose()
   }
   $voice.Dispose()
   exit
 }
 $engine.SetInputToDefaultAudioDevice()
 [Console]::WriteLine('READY')
 # A microphone muted in Windows gives silence, not an error. Say so.
 try {
 Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMicVolume { int a(); int b(); int c(); int d(); int e(); int f(); int GetMasterVolumeLevelScalar(out float level); int g(); int h(); int i(); int j(); int k(); int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute); }
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMicDevice { int Activate(ref Guid id, int context, IntPtr options, [MarshalAs(UnmanagedType.IUnknown)] out object found); }
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMicDevices { int a(); int GetDefaultAudioEndpoint(int flow, int role, out IMicDevice device); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MicDevices {}
public static class Mic {
  public static bool Off() {
    IMicDevice device; object found; bool mute; float level; Guid id = typeof(IMicVolume).GUID;
    Marshal.ThrowExceptionForHR(((IMicDevices)new MicDevices()).GetDefaultAudioEndpoint(1, 0, out device));
    Marshal.ThrowExceptionForHR(device.Activate(ref id, 23, IntPtr.Zero, out found));
    var volume = (IMicVolume)found;
    Marshal.ThrowExceptionForHR(volume.GetMute(out mute));
    Marshal.ThrowExceptionForHR(volume.GetMasterVolumeLevelScalar(out level));
    return mute || level < 0.01f;
  }
}
'@
 } catch {}
 $off=$false
 while($true){
   try {
     $now=[Mic]::Off()
     if($now -ne $off){$off=$now; [Console]::WriteLine($(if($off){'MUTED'}else{'UNMUTED'}))}
   } catch {}
   $r=$engine.Recognize([TimeSpan]::FromSeconds(3))
   $verdict=Judge $r
   if($verdict -eq 'ASK'){
     $wave=[IO.MemoryStream]::new()
     $r.Audio.WriteToWaveStream($wave)
     [Console]::WriteLine('ASK '+[Convert]::ToBase64String($wave.ToArray()))
     $wave.Dispose()
   }
   elseif($verdict){[Console]::WriteLine($verdict+' '+$r.Text)}
   # How close a try at the wake words came, never what else was said.
   elseif($r -and $r.Text -match '^(hey|hi|hello|ok|okay) jarvis'){[Console]::WriteLine('CLOSE '+[math]::Round($r.Confidence,2))}
 }
} finally {$engine.Dispose()}
