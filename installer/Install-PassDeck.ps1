# Installs PassDeck on a SteamOS device from this PC, while the device stays in Gaming Mode.
#
# It uses SteamOS's own developer pairing: you approve this PC once on the device, the
# files are copied over SSH, and this PC's access is taken away again at the end.
# Without that pairing (Developer Mode off, or a system like Bazzite) but with SSH already on,
# the device's own password is used once instead.
#
#   Install-PassDeck.ps1                     install or update
#   Install-PassDeck.ps1 -Deck 192.168.1.20  skip looking for the device
#   Install-PassDeck.ps1 -Deck ... -User me  not SteamOS: sign in as this user, with its password
#   Install-PassDeck.ps1 -KeepAccess         stay paired, for quick updates
#   Install-PassDeck.ps1 -Remove             uninstall (your installed games stay)
param(
  [string]$Deck,
  [string]$User,
  [switch]$KeepAccess,
  [switch]$Remove,
  [string]$StateDir = (Join-Path $env:LOCALAPPDATA 'PassDeck'),
  [int]$PairPort = 32000,
  [int]$SshPort = 22
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::Expect100Continue = $false
$ProgressPreference = 'SilentlyContinue'
# Windows' own tar and ssh, even where Git's versions come first; those read C:\ paths differently.
$env:PATH = "$env:SystemRoot\System32;$env:SystemRoot\System32\OpenSSH;$env:PATH"

# Sent by Valve's own SteamOS Devkit Client with every pairing request.
$PairPhrase = '900b919520e4cf601998a71eec318fec'
$Root = Split-Path $PSScriptRoot -Parent
$Key = Join-Path $StateDir 'id_rsa'
$Hosts = Join-Path $StateDir 'known_hosts'
$Config = Join-Path $StateDir 'ssh_config'

function Step($text) { Write-Host "`n$text" -ForegroundColor Green }
function Stop-Here($text) { Write-Host "`n$text" -ForegroundColor Red; exit 1 }

# A string even when there is no console to ask, so a question can never repeat forever.
function Ask($question) { "$(Read-Host $question)".Trim() }

function Get-Login($address) {
  try { (Invoke-WebRequest "http://${address}:$PairPort/login-name" -UseBasicParsing -TimeoutSec 4).Content.Trim() } catch { $null }
}

function Test-Port($address, $port) {
  $client = New-Object Net.Sockets.TcpClient
  try { $client.ConnectAsync($address, $port).Wait(4000) } catch { $false } finally { $client.Dispose() }
}

# Our own settings file: the user's SSH setup stays out of it, and folders with spaces work.
function Write-SshConfig {
  $quoted = { param($file) '"' + $file.Replace('\', '/').Replace('%', '%%') + '"' }
  [IO.File]::WriteAllText($Config, @(
    "IdentityFile $(& $quoted $Key)", 'IdentitiesOnly yes', 'BatchMode yes',
    "UserKnownHostsFile $(& $quoted $Hosts)", 'StrictHostKeyChecking accept-new',
    'ConnectTimeout 10', 'ServerAliveInterval 15', '') -join "`n")
}
function Invoke-Deck($command) {
  & ssh.exe -F $Config -p $SshPort "$script:Login@$script:Deck" $command | Out-Host
  $LASTEXITCODE
}

foreach ($tool in 'ssh.exe', 'scp.exe', 'ssh-keygen.exe', 'tar.exe') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
    Stop-Here "Windows is missing $tool. Add 'OpenSSH Client' in Settings > System > Optional features, then try again."
  }
}
New-Item -ItemType Directory -Force $StateDir | Out-Null
Write-SshConfig

Step '1 of 4  Finding your device'
if (-not $Deck) {
  foreach ($name in 'steamdeck.local', 'steamdeck') { if (Get-Login $name) { $Deck = $name; break } }
}
$byPassword = $false
while (-not ($Deck -and ($Login = Get-Login $Deck))) {
  if ($Deck -and (Test-Port $Deck $SshPort)) {
    if ($User) { $Login = $User; $byPassword = $true; break }
    Write-Host "  Connected to $Deck. It has no SteamOS pairing, which is normal on Bazzite and other systems."
    Write-Host '  Type the user name you use on the device, then press Enter. Its password comes next.'
    Write-Host '  (On SteamOS: turn on Developer Mode in Settings > System, then type r. Type q to stop.)'
    $Login = Ask '  User name'
    if ($Login -in 'q', '') { exit 1 }
    if ($Login -eq 'r') { continue }
    $byPassword = $true
    break
  }
  if ($Deck) { Write-Host "  No answer from $Deck - is it awake, and on this network?" -ForegroundColor Yellow }
  Write-Host @'
  On the device, in Gaming Mode:
    1. Steam button > Settings > System > turn on Developer Mode.
    2. Settings > Internet > your network shows its IP address.
  Both devices must be on the same home network.
'@
  $Deck = (Ask '  IP address of the device (or q to stop)').Trim(' .')
  if ($Deck -in 'q', '') { exit 1 }
}
# Both values become part of commands, so accept only what an address and a user name can look like.
if ($Deck -notmatch '^[A-Za-z0-9][A-Za-z0-9.:-]*$') { Stop-Here 'That is not a valid address.' }
if ($Login -notmatch '^[a-z_][a-z0-9_-]{0,31}$') { Stop-Here 'That is not a valid user name.' }
Write-Host "  Found it at $Deck"

Step '2 of 4  Pairing'
$paired = (Test-Path $Key) -and ((Invoke-Deck 'true') -eq 0)
if ($paired) { Write-Host '  Already paired with this PC' }
while (-not $paired) {
  if (-not (Test-Path $Key)) {
    $empty = if ($PSVersionTable.PSVersion.Major -ge 7) { '' } else { '""' }
    & ssh-keygen.exe -q -t rsa -b 3072 -N $empty -C 'PassDeck-installer' -f $Key
    if ($LASTEXITCODE -ne 0) { Stop-Here 'Could not create a key for the pairing.' }
  }
  $public = (Get-Content "$Key.pub" -Raw).Trim()
  Remove-Item $Hosts -ErrorAction SilentlyContinue # a reinstalled device has a new identity
  if ($byPassword) {
    Write-Host "  Next comes the password of $Login on $Deck. Nothing shows while you type, and it is not stored."
    $null = Ask '  Press Enter when you are ready to type it. The device then waits about two minutes'
    $add = "umask 077; mkdir -p ~/.ssh && printf '\n%s\n' '$public' >> ~/.ssh/authorized_keys && { restorecon -RF ~/.ssh 2>/dev/null || true; }"
    & ssh.exe -F $Config -o BatchMode=no -o 'PreferredAuthentications=password,keyboard-interactive' -p $SshPort "$Login@$Deck" $add | Out-Host
    $paired = ($LASTEXITCODE -eq 0) -and ((Invoke-Deck 'true') -eq 0)
    if (-not $paired) { Write-Host '  That did not work. Check the user name and password, or type it sooner.' -ForegroundColor Yellow }
  } else {
    Write-Host '  On the device: Settings > Developer > Pair new host.'
    Write-Host '  Approving also turns on the device''s SSH server, which stays on. The README has the details.'
    $null = Ask '  Press Enter here, then approve the request on the device within 30 seconds'
    try {
      Invoke-WebRequest "http://${Deck}:$PairPort/register" -Method Post -ContentType 'text/plain' -Body "$public $PairPhrase`n" -UseBasicParsing -TimeoutSec 60 | Out-Null
      # The device turns its SSH server on as part of the approval; give it a moment.
      for ($i = 0; $i -lt 8 -and -not $paired; $i++) { Start-Sleep -Milliseconds 700; $paired = (Invoke-Deck 'true') -eq 0 }
      if (-not $paired) { Write-Host '  Approved, but the device does not accept the connection yet.' -ForegroundColor Yellow }
    } catch {
      $why = $_.ErrorDetails.Message
      if (-not $why -and $_.Exception.Response) { $why = (New-Object IO.StreamReader($_.Exception.Response.GetResponseStream())).ReadToEnd() }
      if (-not $why) { $why = $_.Exception.Message }
      if ($why -match '"error":\s*"([^"]+)"') { $why = $Matches[1] }
      Write-Host "  Not paired: $why" -ForegroundColor Yellow
    }
  }
  if (-not $paired -and (Ask '  Try again? (y/n)') -notmatch '^y') { exit 1 }
}

Step '3 of 4  Copying files'
$payload = Join-Path $StateDir 'passdeck.tar'
& tar.exe -cf $payload -C $Root app installer/deck
if ($LASTEXITCODE -ne 0) { Stop-Here 'Could not pack the files.' }
& scp.exe -F $Config -q -P $SshPort $payload "${Login}@${Deck}:passdeck-install.tar"
if ($LASTEXITCODE -ne 0) { Stop-Here 'Could not copy the files to the device.' }
Remove-Item $payload
$unpack = 'set -eu; cd ~; rm -rf .cache/passdeck-install; mkdir -p .cache/passdeck-install; tar -xf passdeck-install.tar -C .cache/passdeck-install; rm passdeck-install.tar'
if ((Invoke-Deck $unpack) -ne 0) { Stop-Here 'Could not unpack the files on the device.' }
$script = 'bash ~/.cache/passdeck-install/installer/deck/install.sh'

if ($Remove) {
  Step '4 of 4  Removing PassDeck'
  $code = Invoke-Deck "$script remove"
} else {
  Step '4 of 4  Installing (downloads about 145 MB on the device the first time)'
  $code = Invoke-Deck "$script install"
  if ($code -eq 3) {
    Write-Host '  PassDeck is installed, but Steam did not confirm adding it.' -ForegroundColor Yellow
    if ((Ask '  Is PassDeck in your library, under Non-Steam? (y/n)') -match '^y') { $code = 0 }
    else { $code = Invoke-Deck "$script add-devkit" }
  }
}
if ($code -ne 0) { Stop-Here 'It did not finish. You can run this again; no new pairing is needed.' }

$null = Invoke-Deck 'cd ~ && rm -rf .cache/passdeck-install'
if (-not $KeepAccess) {
  # Take this PC's key off the device again. Other keys stay as they are.
  $blob = (Get-Content "$Key.pub" -Raw).Split(' ')[1]
  $revoke = "cd ~/.ssh && { grep -vF '$blob' authorized_keys || true; } > passdeck.tmp && cat passdeck.tmp > authorized_keys && rm passdeck.tmp && ! grep -qF '$blob' authorized_keys"
  if ((Invoke-Deck $revoke) -eq 0) { Remove-Item $Key, "$Key.pub", $Hosts, $Config -ErrorAction SilentlyContinue; Write-Host '  This PC no longer has access to the device.' }
  else { Write-Host '  Could not remove this PC''s key from the device. Run this again to retry.' -ForegroundColor Yellow }
}
if ($Remove) { Step 'PassDeck is removed.' } else { Step 'Done. On the device, open Library > Non-Steam > PassDeck.' }
