/**
 * Custom Installer Builder — generate unattended install commands and
 * shell scripts that apply a permanent MindCore Desk/MindCore Desk server config.
 *
 * This does not compile or code-sign MSI/EXE packages. It references
 * prebuilt artifacts and injects ID / relay / API / key (and an optional
 * permanent password) via msiexec properties, --config, --silent-install,
 * and config files.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const keyService = require('./keyService');
const clientConfigHost = require('./clientConfigHost');
const { buildSupportCustomTxt } = require('./customTxtBuilder');
const AdmZip = require('adm-zip');

const DEFAULT_ID_SERVER = '104.207.90.103';
const DEFAULT_RELAY_SERVER = '104.207.90.103';
const DEFAULT_API_URL = 'http://104.207.90.103:21121';
const DEFAULT_SERVER_KEY = 'ddU+/IrwdxX+Y/CGwJK7Ap3/lGNvYrLMTXcizekHlWo=';
const DEFAULT_MSI_NAME = 'betterdesk-1.5.0-x86_64.msi';
const DEFAULT_EXE_NAME = 'betterdesk-1.5.0-x86_64.exe';
const DEFAULT_ONECLICK_NAME = 'betterdesk-1.5.0-x86_64-oneclick.exe';

const PLATFORMS = ['windows-msi', 'windows-exe', 'linux-shell', 'macos-shell'];

function firstNonEmpty(...vals) {
    for (const v of vals) {
        const s = String(v == null ? '' : v).trim();
        if (s) return s;
    }
    return '';
}

function env(name) {
    return firstNonEmpty(process.env[name]);
}

function downloadLinks() {
    const actionsUrl = env('MINDCONNECT_CLIENT_ACTIONS_URL')
        || 'https://github.com/corey4smith1980-max/MindConnect-Client/actions';
    const releasesUrl = env('MINDCONNECT_CLIENT_RELEASES_URL')
        || 'https://github.com/corey4smith1980-max/MindConnect-Client/releases';
    const upstreamReleases = 'https://github.com/UNITRONIX/BetterDesk-Client/releases';
    return {
        actionsUrl,
        releasesUrl,
        upstreamReleasesUrl: upstreamReleases,
        windowsMsiUrl: env('MINDCONNECT_WINDOWS_MSI_URL') || '',
        windowsExeUrl: env('MINDCONNECT_WINDOWS_EXE_URL') || '',
        linuxPackageUrl: env('MINDCONNECT_LINUX_PACKAGE_URL') || '',
        macosPackageUrl: env('MINDCONNECT_MACOS_PACKAGE_URL') || '',
        msiFilename: env('MINDCONNECT_WINDOWS_MSI_NAME') || DEFAULT_MSI_NAME,
        exeFilename: env('MINDCONNECT_WINDOWS_EXE_NAME') || DEFAULT_EXE_NAME,
    };
}


function deployRoot() {
    return path.resolve(__dirname, '../../..');
}

function hostedDownloadsDir() {
    const override = env('MINDCONNECT_DOWNLOADS_DIR');
    return override
        ? (path.isAbsolute(override) ? override : path.resolve(deployRoot(), override))
        : path.join(deployRoot(), 'downloads');
}

function hostedInstaller(kind) {
    const isMsi = kind !== 'exe';
    const envPath = env(isMsi ? 'MINDCONNECT_WINDOWS_MSI_PATH' : 'MINDCONNECT_WINDOWS_EXE_PATH');
    const defaultName = isMsi
        ? (env('MINDCONNECT_WINDOWS_MSI_NAME') || DEFAULT_MSI_NAME)
        : (env('MINDCONNECT_WINDOWS_EXE_NAME') || DEFAULT_EXE_NAME);
    const expectedExt = isMsi ? '.msi' : '.exe';
    const candidates = [];
    if (envPath) {
        candidates.push(path.isAbsolute(envPath) ? envPath : path.resolve(deployRoot(), envPath));
    }
    candidates.push(path.join(hostedDownloadsDir(), defaultName));

    for (const candidate of candidates) {
        try {
            const resolved = fs.realpathSync(candidate);
            const st = fs.statSync(resolved);
            if (!st.isFile()) continue;
            if (path.extname(resolved).toLowerCase() !== expectedExt) continue;
            return {
                available: true,
                path: resolved,
                filename: path.basename(resolved),
                size: st.size,
                url: isMsi ? '/downloads/windows-msi' : '/downloads/windows-exe',
            };
        } catch (_) {
            // try next candidate
        }
    }
    return {
        available: false,
        path: null,
        filename: defaultName,
        size: 0,
        url: isMsi ? '/downloads/windows-msi' : '/downloads/windows-exe',
    };
}


function hostedOneclick() {
    const defaultName = env('MINDCONNECT_WINDOWS_ONECLICK_NAME') || DEFAULT_ONECLICK_NAME;
    const candidate = path.join(hostedDownloadsDir(), defaultName);
    try {
        const resolved = fs.realpathSync(candidate);
        const st = fs.statSync(resolved);
        if (!st.isFile()) {
            throw new Error('not a file');
        }
        if (path.extname(resolved).toLowerCase() !== '.exe') {
            throw new Error('unexpected extension');
        }
        const dir = fs.realpathSync(hostedDownloadsDir());
        if (resolved !== dir && !resolved.startsWith(dir + path.sep)) {
            throw new Error('outside downloads dir');
        }
        return {
            available: true,
            path: resolved,
            filename: path.basename(resolved),
            size: st.size,
            url: '/downloads/' + encodeURIComponent(path.basename(resolved)),
        };
    } catch (_) {
        return {
            available: false,
            path: null,
            filename: defaultName,
            size: 0,
            url: '/downloads/' + encodeURIComponent(defaultName),
        };
    }
}

async function getDefaults(req) {
    let endpoints = { host: '', relay: '', api: '' };
    try {
        endpoints = clientConfigHost.resolveMindCoreDeskEndpoints(req);
    } catch (_) {
        // fall through to env / baked defaults
    }
    let pubKey = '';
    try {
        pubKey = (await keyService.resolvePublicKey()) || '';
    } catch (_) {
        pubKey = keyService.getPublicKey() || '';
    }
    return {
        idServer: firstNonEmpty(
            endpoints.host,
            env('PUBLIC_SERVER_ID'),
            env('BETTERDESK_ID_SERVER'),
            DEFAULT_ID_SERVER
        ),
        relayServer: firstNonEmpty(
            endpoints.relay,
            env('PUBLIC_RELAY_SERVER'),
            env('BETTERDESK_RELAY_SERVER'),
            DEFAULT_RELAY_SERVER
        ),
        apiUrl: firstNonEmpty(
            endpoints.api,
            env('PUBLIC_API_URL'),
            env('BETTERDESK_API_URL'),
            DEFAULT_API_URL
        ),
        serverKey: firstNonEmpty(
            env('PUBLIC_SERVER_KEY'),
            env('BETTERDESK_SERVER_KEY'),
            pubKey,
            DEFAULT_SERVER_KEY
        ),
        downloads: downloadLinks(),
        hosted: {
            msi: hostedInstaller('msi'),
            exe: hostedInstaller('exe'),
            oneclick: hostedOneclick(),
        },
    };
}

function shellSingleQuote(value) {
    return `'${String(value == null ? '' : value).replace(/'/g, `'\\''`)}'`;
}

function powershellSingleQuote(value) {
    return `'${String(value == null ? '' : value).replace(/'/g, "''")}'`;
}

function msiexecProperty(value) {
    const s = String(value == null ? '' : value);
    if (s === '') return '""';
    if (/[\s"&<>|^%]/.test(s)) {
        return `"${s.replace(/"/g, '\\"')}"`;
    }
    return s;
}

function validateInput(body = {}) {
    const platform = String(body.platform || 'windows-msi').trim();
    if (!PLATFORMS.includes(platform)) {
        const err = new Error('unsupported_platform');
        err.code = 'unsupported_platform';
        throw err;
    }
    const idServer = firstNonEmpty(body.idServer, body.host);
    const relayServer = firstNonEmpty(body.relayServer, body.relay, idServer);
    const apiUrl = firstNonEmpty(body.apiUrl, body.api);
    const serverKey = firstNonEmpty(body.serverKey, body.key);
    const permanentPassword = String(body.permanentPassword || body.password || '');
    if (!idServer || !relayServer || !apiUrl || !serverKey) {
        const err = new Error('fields_required');
        err.code = 'fields_required';
        throw err;
    }
    if (serverKey && !keyService.isValidMindCoreDeskPublicKey(serverKey)) {
        const err = new Error('invalid_server_key');
        err.code = 'invalid_server_key';
        throw err;
    }
    try {
        const u = new URL(apiUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
            throw new Error('bad');
        }
    } catch (_) {
        const err = new Error('invalid_api_url');
        err.code = 'invalid_api_url';
        throw err;
    }
    return { platform, idServer, relayServer, apiUrl, serverKey, permanentPassword };
}

function tomlConfig({ idServer, relayServer, apiUrl, serverKey }) {
    return [
        `rendezvous_server = '${idServer.replace(/'/g, '')}'`,
        '',
        '[options]',
        `custom-rendezvous-server = '${idServer.replace(/'/g, '')}'`,
        `relay-server = '${relayServer.replace(/'/g, '')}'`,
        `api-server = '${apiUrl.replace(/'/g, '')}'`,
        `key = '${serverKey.replace(/'/g, '')}'`,
        "hide-server-settings = 'Y'",
        "approval-mode = 'password'",
        '',
    ].join('\n');
}

function unixInstallScript(opts, osName) {
    const {
        idServer, relayServer, apiUrl, serverKey, permanentPassword, deployString,
    } = opts;
    const links = downloadLinks();
    const packageUrl = osName === 'macos' ? links.macosPackageUrl : links.linuxPackageUrl;
    const confRust = osName === 'macos'
        ? '$HOME/Library/Preferences/MindCore Desk/MindCore Desk2.toml'
        : '${HOME}/.config/rustdesk/MindCore Desk2.toml';
    const confBetter = osName === 'macos'
        ? '$HOME/Library/Preferences/MindCore Desk/MindCore Desk2.toml'
        : '${HOME}/.config/betterdesk/MindCore Desk2.toml';

    const passwordBlock = permanentPassword
        ? [
            `PERMANENT_PASSWORD=${shellSingleQuote(permanentPassword)}`,
            'if [[ -n "$PERMANENT_PASSWORD" ]]; then',
            '  "$BIN" --password "$PERMANENT_PASSWORD" || true',
            'fi',
        ].join('\n')
        : '# No permanent password was supplied in the builder. Set one later with: "$BIN" --password \'...\'';

    const serviceBlock = osName === 'macos'
        ? [
            'if [[ -x "$BIN" ]]; then',
            '  "$BIN" --service >/dev/null 2>&1 || true',
            'fi',
            'echo "If a LaunchDaemon exists for the app, it has been left enabled. Reboot or re-login if the agent is not running yet."',
        ].join('\n')
        : [
            'if command -v systemctl >/dev/null 2>&1; then',
            '  if systemctl list-unit-files --type=service 2>/dev/null | grep -Eq "^(rustdesk|betterdesk)\\.service"; then',
            '    systemctl enable --now rustdesk.service 2>/dev/null || systemctl enable --now betterdesk.service 2>/dev/null || true',
            '  else',
            '    "$BIN" --service >/dev/null 2>&1 || true',
            '  fi',
            'else',
            '  "$BIN" --service >/dev/null 2>&1 || true',
            'fi',
        ].join('\n');

    const extraBins = osName === 'macos'
        ? [
            '  /Applications/MindCore Desk.app/Contents/MacOS/MindCore Desk',
            '  /Applications/MindCore Desk.app/Contents/MacOS/MindCore Desk',
            '  /Applications/MindConnect.app/Contents/MacOS/MindConnect',
        ].join('\n')
        : [
            '  /usr/bin/betterdesk',
            '  /usr/bin/rustdesk',
            '  /usr/share/betterdesk/betterdesk',
            '  /usr/share/rustdesk/rustdesk',
        ].join('\n');

    return `#!/usr/bin/env bash
# MindConnect / MindCore Desk unattended host installer
# Generated by the MindCore Desk Agents Custom Installer Builder.
# This script does not compile a package. Install a prebuilt client first,
# then this script writes the permanent server configuration and starts the service.
set -euo pipefail

if [[ \${EUID:-\$(id -u)} -ne 0 ]]; then
  echo "Please run this script as root (sudo)." >&2
  exit 1
fi

ID_SERVER=${shellSingleQuote(idServer)}
RELAY_SERVER=${shellSingleQuote(relayServer)}
API_URL=${shellSingleQuote(apiUrl)}
SERVER_KEY=${shellSingleQuote(serverKey)}
DEPLOY_STRING=${shellSingleQuote(deployString)}
PACKAGE_HINT=${shellSingleQuote(packageUrl || links.actionsUrl)}

resolve_bin() {
  local c p
  for c in betterdesk rustdesk mindconnect-desk mindconnect; do
    if command -v "\$c" >/dev/null 2>&1; then
      command -v "\$c"
      return 0
    fi
  done
  for p in \\
${extraBins}; do
    if [[ -x "\$p" ]]; then
      echo "\$p"
      return 0
    fi
  done
  return 1
}

if ! BIN=\$(resolve_bin); then
  echo "No MindCore Desk / MindCore Desk / MindConnect binary was found on this system."
  echo "Download a prebuilt ${osName} package from:"
  echo "  \$PACKAGE_HINT"
  echo "Install that package, then re-run this script."
  exit 1
fi

echo "Using binary: \$BIN"
"\$BIN" --config "\$DEPLOY_STRING" || true
${passwordBlock}

# Fallback TOML (used if --config is ignored by this build)
write_toml() {
  local dest="\$1"
  mkdir -p "\$(dirname "\$dest")"
  cat > "\$dest" <<EOF
rendezvous_server = '\${ID_SERVER}'

[options]
custom-rendezvous-server = '\${ID_SERVER}'
relay-server = '\${RELAY_SERVER}'
api-server = '\${API_URL}'
key = '\${SERVER_KEY}'
hide-server-settings = 'Y'
approval-mode = 'password'
EOF
  chmod 600 "\$dest" 2>/dev/null || true
}
write_toml "${confRust}"
write_toml "${confBetter}"

${serviceBlock}

echo
echo "Permanent server configuration applied:"
echo "  ID / rendezvous : \$ID_SERVER"
echo "  Relay           : \$RELAY_SERVER"
echo "  API             : \$API_URL"
echo "The host should now register with this MindConnect Desk server."
echo "This script contains any permanent password you entered in the builder; store it securely."
`;
}

function windowsPowershell({ idServer, relayServer, apiUrl, serverKey, permanentPassword, deployString, kind }) {
    const links = downloadLinks();
    const pkgName = kind === 'exe' ? links.exeFilename : links.msiFilename;
    const pkgUrl = kind === 'exe' ? links.windowsExeUrl : links.windowsMsiUrl;
    const passwordLine = permanentPassword
        ? `Start-Process -FilePath $Bin -ArgumentList @('--password', ${powershellSingleQuote(permanentPassword)}) -Wait -NoNewWindow`
        : '# No permanent password was supplied. Set one later with: rustdesk.exe --password \'...\''

    const installBlock = kind === 'exe'
        ? [
            `$Exe = Join-Path $PSScriptRoot ${powershellSingleQuote(pkgName)}`,
            `if (-not (Test-Path $Exe)) { $Exe = ${powershellSingleQuote(pkgName)} }`,
            `if (-not (Test-Path $Exe)) { throw "Place ${pkgName} next to this script (download from GitHub Actions / releases) and re-run." }`,
            `Start-Process -FilePath $Exe -ArgumentList @('--silent-install') -Wait -Verb RunAs`,
        ].join('\n')
        : [
            `$Msi = Join-Path $PSScriptRoot ${powershellSingleQuote(pkgName)}`,
            `if (-not (Test-Path $Msi)) { $Msi = ${powershellSingleQuote(pkgName)} }`,
            `if (-not (Test-Path $Msi)) { throw "Place ${pkgName} next to this script (download from GitHub Actions / releases) and re-run." }`,
            `$msiArgs = @('/i', $Msi, '/qn', '/norestart',`,
            `  "RENDEZVOUS_SERVER=${idServer}",`,
            `  "RELAY_SERVER=${relayServer}",`,
            `  "API_SERVER=${apiUrl}",`,
            `  "KEY=${serverKey}"${permanentPassword ? `,` : ''}`,
            permanentPassword ? `  "PERMANENTPASSWORD=${permanentPassword}"` : '',
            `)`,
            `Start-Process -FilePath 'msiexec.exe' -ArgumentList $msiArgs -Wait -Verb RunAs`,
        ].filter(Boolean).join('\n');

    return `# MindConnect / MindCore Desk unattended host installer (Windows ${kind === 'exe' ? 'EXE' : 'MSI'})
# Generated by the MindCore Desk Agents Custom Installer Builder.
# This does not compile or sign an installer. It installs a prebuilt package
# and injects the permanent server configuration.
# Run from an elevated PowerShell session.
$ErrorActionPreference = 'Stop'

# Prebuilt package (download from GitHub Actions if you do not already have it):
# ${pkgUrl || links.actionsUrl}

${installBlock}

$candidates = @(
  (Join-Path $env:ProgramFiles 'MindCore Desk\\betterdesk.exe'),
  (Join-Path $env:ProgramFiles 'MindCore Desk\\rustdesk.exe'),
  (Join-Path $env:ProgramFiles 'MindConnect\\mindconnect.exe')
)
$Bin = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $Bin) { throw 'Client binary not found under Program Files after install.' }

# Deploy string = reverse(base64(json of host/relay/api/key)), same as MindCore Desk --config
Start-Process -FilePath $Bin -ArgumentList @('--config', ${powershellSingleQuote(deployString)}) -Wait -NoNewWindow
${passwordLine}

Write-Host "Permanent server configuration applied for ${idServer}"
Write-Host "Keep this script private if it includes a permanent password."
`;
}

function build(input) {
    const cfg = validateInput(input);
    const payload = keyService.buildMindCoreDeskConfigPayload({
        host: cfg.idServer,
        relay: cfg.relayServer,
        api: cfg.apiUrl,
    }, { publicKey: cfg.serverKey, useHttps: String(cfg.apiUrl).startsWith('https://') });
    const deployString = keyService.encodeMindCoreDeskCliConfigString(payload);
    const configUri = keyService.encodeMindCoreDeskConfigUri(payload);
    const overrideSettings = buildSupportCustomTxt({
        appName: 'MindConnect Agent',
        host: cfg.idServer,
        relay: cfg.relayServer,
        api: cfg.apiUrl,
        key: cfg.serverKey,
        disableSettings: true,
    })['override-settings'];
    const links = downloadLinks();
    const hasPassword = Boolean(cfg.permanentPassword);

    const msiexecParts = [
        'msiexec /i',
        msiexecProperty(links.msiFilename),
        '/qn /norestart',
        `RENDEZVOUS_SERVER=${msiexecProperty(cfg.idServer)}`,
        `RELAY_SERVER=${msiexecProperty(cfg.relayServer)}`,
        `API_SERVER=${msiexecProperty(cfg.apiUrl)}`,
        `KEY=${msiexecProperty(cfg.serverKey)}`,
    ];
    if (hasPassword) {
        msiexecParts.push(`PERMANENTPASSWORD=${msiexecProperty(cfg.permanentPassword)}`);
    }
    const msiexecCommand = msiexecParts.join(' ');

    const exeInstall = `${links.exeFilename} --silent-install`;
    const exeConfig = `"%ProgramFiles%\\MindCore Desk\\betterdesk.exe" --config ${powershellSingleQuote(deployString)}`
        + (hasPassword
            ? `\r\n"%ProgramFiles%\\MindCore Desk\\betterdesk.exe" --password ${powershellSingleQuote(cfg.permanentPassword)}`
            : '');

    const script = cfg.platform === 'windows-msi' || cfg.platform === 'windows-exe'
        ? windowsPowershell({ ...cfg, deployString, kind: cfg.platform === 'windows-exe' ? 'exe' : 'msi' })
        : unixInstallScript({ ...cfg, deployString }, cfg.platform === 'macos-shell' ? 'macos' : 'linux');

    const filename = {
        'windows-msi': 'mindconnect-install-windows-msi.ps1',
        'windows-exe': 'mindconnect-install-windows-exe.ps1',
        'linux-shell': 'mindconnect-install-linux.sh',
        'macos-shell': 'mindconnect-install-macos.sh',
    }[cfg.platform];

    return {
        platform: cfg.platform,
        compilesMsi: false,
        idServer: cfg.idServer,
        relayServer: cfg.relayServer,
        apiUrl: cfg.apiUrl,
        serverKey: cfg.serverKey,
        hasPermanentPassword: hasPassword,
        overrideSettings,
        overrideSettingsText: JSON.stringify(overrideSettings, null, 2),
        deployString,
        configUri,
        toml: tomlConfig(cfg),
        msiexecCommand,
        exeSilentInstall: exeInstall,
        exeConfigCommands: exeConfig,
        script,
        filename,
        downloads: links,
        notes: [
            'This builder does not compile or code-sign a Windows MSI/EXE. Use a prebuilt installer from GitHub Actions or a release, then inject server settings with the commands and scripts below.',
            'GitHub Actions artifacts usually require a signed-in GitHub account and expire; prefer a copied local file or a published release asset when available.',
            'override-settings wins over saved client config (custom-rendezvous-server, relay-server, api-server, key, hide-server-settings).',
            'If MSI properties are ignored by a given build, run the post-install --config (and --password) commands after msiexec / --silent-install.',
            hasPassword
                ? 'The generated script and msiexec command include the permanent/unattended password you entered. Treat them as secrets.'
                : 'No permanent password was set. The host may still require on-screen approval until you set one.',
        ],
    };
}


function assertCmdSafePassword(password) {
    if (!password) return;
    if (/[\r\n\x00-\x1f\x7f"]/.test(String(password))) {
        const err = new Error('unsafe_password');
        err.code = 'unsafe_password';
        throw err;
    }
}

function cmdSetLine(name, value) {
    return `set "${name}=${String(value == null ? '' : value).replace(/%/g, '%%')}"`;
}

function safePackageFilename(name, fallback) {
    const base = path.basename(String(name || fallback || 'installer.bin'));
    if (!base || base === '.' || base === '..' || /[\\/]/.test(base) || /[\r\n"]/.test(base)) {
        return fallback || 'installer.bin';
    }
    return base;
}

function packageZipName(idServer) {
    const slug = String(idServer || 'server')
        .replace(/[^A-Za-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64) || 'server';
    return `mindconnect-installer-${slug}-windows.zip`;
}

function windowsCmdScript({
    platform, idServer, relayServer, apiUrl, serverKey,
    permanentPassword, deployString, packageFilename,
}) {
    const hasPassword = Boolean(permanentPassword);
    const isExe = platform === 'windows-exe';
    const hostEcho = String(idServer || '').replace(/[\r\n].*$/s, '');
    const lines = [
        '@echo off',
        'setlocal EnableExtensions DisableDelayedExpansion',
        'cd /d "%~dp0"',
        '',
        'net session >nul 2>&1',
        'if errorlevel 1 (',
        '  echo This package must run as Administrator.',
        '  echo Right-click silent-install.cmd and choose "Run as administrator".',
        '  echo Windows may also show a single UAC prompt.',
        '  pause',
        '  exit /b 1',
        ')',
        '',
        `set "PACKAGE=%~dp0${packageFilename}"`,
        'if not exist "%PACKAGE%" (',
        '  echo The installer file was not found next to this script:',
        '  echo   %PACKAGE%',
        '  echo Extract the entire ZIP to one folder and try again.',
        '  pause',
        '  exit /b 1',
        ')',
        '',
        cmdSetLine('ID_SERVER', idServer),
        cmdSetLine('RELAY_SERVER', relayServer),
        cmdSetLine('API_URL', apiUrl),
        cmdSetLine('SERVER_KEY', serverKey),
        cmdSetLine('DEPLOY_STRING', deployString),
    ];
    if (hasPassword) {
        lines.push(cmdSetLine('PERMANENT_PASSWORD', permanentPassword));
    }
    lines.push('', 'echo Installing MindConnect / MindCore Desk silently...');
    if (isExe) {
        lines.push('"%PACKAGE%" --silent-install');
        lines.push('if errorlevel 1 (');
        lines.push('  echo Silent install failed.');
        lines.push('  pause');
        lines.push('  exit /b 1');
        lines.push(')');
    } else {
        let msiexec = 'msiexec /i "%PACKAGE%" /qn /norestart RENDEZVOUS_SERVER="%ID_SERVER%" RELAY_SERVER="%RELAY_SERVER%" API_SERVER="%API_URL%" KEY="%SERVER_KEY%"';
        if (hasPassword) msiexec += ' PERMANENTPASSWORD="%PERMANENT_PASSWORD%"';
        lines.push(msiexec);
        lines.push('if errorlevel 1 (');
        lines.push('  echo msiexec failed. Right-click silent-install.cmd and choose Run as administrator.');
        lines.push('  pause');
        lines.push('  exit /b 1');
        lines.push(')');
    }
    lines.push(
        '',
        'set "BIN="',
        'if exist "%ProgramFiles%\\MindCore Desk\\betterdesk.exe" set "BIN=%ProgramFiles%\\MindCore Desk\\betterdesk.exe"',
        'if not defined BIN if exist "%ProgramFiles%\\MindCore Desk\\rustdesk.exe" set "BIN=%ProgramFiles%\\MindCore Desk\\rustdesk.exe"',
        'if not defined BIN if exist "%ProgramFiles(x86)%\\MindCore Desk\\betterdesk.exe" set "BIN=%ProgramFiles(x86)%\\MindCore Desk\\betterdesk.exe"',
        'if not defined BIN if exist "%ProgramFiles(x86)%\\MindCore Desk\\rustdesk.exe" set "BIN=%ProgramFiles(x86)%\\MindCore Desk\\rustdesk.exe"',
        '',
        'if not defined BIN (',
        '  echo The agent was installed, but betterdesk.exe was not found in Program Files.',
        '  echo Apply the server config manually if the host does not appear in the console.',
        '  pause',
        '  exit /b 0',
        ')',
        '',
        'echo Applying server configuration...',
        '"%BIN%" --config "%DEPLOY_STRING%"'
    );
    if (hasPassword) {
        lines.push('"%BIN%" --password "%PERMANENT_PASSWORD%"');
    }
    lines.push(
        '',
        `echo Done. The host should register with ${hostEcho}.`,
        'echo Keep this folder private if silent-install.cmd includes a permanent password.',
        'pause',
        'endlocal'
    );
    return `${lines.join('\r\n')}\r\n`;
}

function customServerReadme({
    platform, packageFilename, idServer, relayServer, apiUrl, hasPassword,
}) {
    const kind = platform === 'windows-exe' ? 'EXE' : 'MSI';
    const lines = [
        'MindConnect custom-server installer package',
        '===========================================',
        '',
        'This ZIP is NOT a rebuilt Windows MSI or EXE. It wraps the prebuilt',
        'MindCore Desk installer already hosted on this console and applies YOUR',
        'server settings at install time (ID / rendezvous, relay, API, key,',
        'and an optional permanent password).',
        '',
        'Custom-server package (ZIP) — extract and run silent-install.cmd.',
        'A true double-click one-click installer with a custom server baked',
        'into the MSI itself still needs a rebuilt MSI on a Windows/WiX',
        'build agent. This Linux console cannot rebuild the MSI.',
        '',
        'Contents',
        '--------',
        `- ${packageFilename}   (prebuilt Windows ${kind})`,
        '- silent-install.cmd            runs the silent install with your config',
        '- silent-install.ps1            optional PowerShell equivalent',
        '- README.txt                    this file',
        '',
        'How to install',
        '--------------',
        '1. Extract this entire ZIP to a folder. Keep the installer and',
        '   silent-install.cmd in the same folder.',
        '2. Double-click silent-install.cmd. Windows may show one User',
        '   Account Control (UAC) prompt. If the script says it needs',
        '   Administrator, right-click silent-install.cmd and choose',
        '   "Run as administrator".',
        '3. When it finishes, the host should register with:',
        '',
        `   ID / rendezvous: ${idServer}`,
        `   Relay:           ${relayServer}`,
        `   API:             ${apiUrl}`,
        '',
        hasPassword
            ? 'A permanent / unattended password was written into silent-install.cmd (and silent-install.ps1). Treat this ZIP as a secret and do not share it.'
            : 'No permanent password was included. Set one later on the host if you want unattended access without on-screen approval.',
        '',
        'This package works for a different ID, relay, API, or key than the',
        'values baked into the prebuilt installer; the .cmd applies your',
        'entered values at install time.',
        '',
    ];
    return `${lines.join('\r\n')}\r\n`;
}

/**
 * Build a self-contained ZIP: prebuilt MSI/EXE + silent-install.cmd/.ps1
 * + README with the operator's entered server config. The optional
 * permanent password is written only into the returned ZIP buffer; this
 * function does not persist it to disk.
 */
function buildCustomServerPackage(input) {
    const requested = input && input.platform ? String(input.platform).trim() : 'windows-msi';
    if (requested !== 'windows-msi' && requested !== 'windows-exe') {
        const err = new Error('unsupported_platform');
        err.code = 'unsupported_platform';
        throw err;
    }
    assertCmdSafePassword(input && input.permanentPassword);
    const built = build({ ...input, platform: requested });
    const kind = requested === 'windows-exe' ? 'exe' : 'msi';
    const hosted = hostedInstaller(kind);
    if (!hosted.available || !hosted.path) {
        const err = new Error('installer_missing');
        err.code = 'installer_missing';
        throw err;
    }
    const packageName = safePackageFilename(
        hosted.filename,
        kind === 'exe' ? DEFAULT_EXE_NAME : DEFAULT_MSI_NAME
    );
    const cmd = windowsCmdScript({
        platform: requested,
        idServer: built.idServer,
        relayServer: built.relayServer,
        apiUrl: built.apiUrl,
        serverKey: built.serverKey,
        permanentPassword: (input && input.permanentPassword) ? String(input.permanentPassword) : '',
        deployString: built.deployString,
        packageFilename: packageName,
    });
    const ps1 = String(built.script || '').replace(/\r?\n/g, '\r\n');
    const readme = customServerReadme({
        platform: requested,
        packageFilename: packageName,
        idServer: built.idServer,
        relayServer: built.relayServer,
        apiUrl: built.apiUrl,
        hasPassword: built.hasPermanentPassword,
    });

    const zip = new AdmZip();
    zip.addLocalFile(hosted.path, '', packageName);
    zip.addFile('silent-install.cmd', Buffer.from(cmd, 'utf8'));
    zip.addFile('silent-install.ps1', Buffer.from(ps1, 'utf8'));
    zip.addFile('README.txt', Buffer.from(readme, 'utf8'));
    const buffer = zip.toBuffer();
    return {
        filename: packageZipName(built.idServer),
        buffer,
        packageName,
        platform: requested,
        idServer: built.idServer,
        relayServer: built.relayServer,
        apiUrl: built.apiUrl,
        hasPermanentPassword: built.hasPermanentPassword,
        size: buffer.length,
        compilesMsi: false,
    };
}

module.exports = {
    PLATFORMS,
    getDefaults,
    build,
    buildCustomServerPackage,
    downloadLinks,
    hostedInstaller,
    hostedOneclick,
    hostedDownloadsDir,
};
