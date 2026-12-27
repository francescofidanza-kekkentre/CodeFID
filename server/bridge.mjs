#!/usr/bin/env node
/**
 * CodeFID Local/Remote CLI Bridge Server
 * Connects the CodeFID Tablet PWA IDE to local CLI tools (Claude Code CLI, Antigravity `agy` CLI, Git, Firebase CLI).
 * Run with: npm run bridge (listens on port 8787 by default)
 *
 * Every request needs the access token printed at startup (Authorization: Bearer <token>),
 * because /api/exec runs shell commands and the port is reachable from the local network.
 * The token is kept in ~/.codefid/bridge-token; CODEFID_BRIDGE_TOKEN overrides it.
 *
 * With --tailscale (npm run bridge:https) it listens only on this computer and Tailscale Serve
 * publishes it over HTTPS to the devices of the same tailnet: browsers, Safari above all, block
 * http:// requests made by the IDE when it is opened from an https:// site.
 */
import http from 'node:http';
import { exec, spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const execAsync = promisify(exec);
const PORT = Number(process.env.CODEFID_BRIDGE_PORT || 8787);
const USE_TAILSCALE = process.argv.includes('--tailscale');
const HOST = USE_TAILSCALE ? '127.0.0.1' : '0.0.0.0';

const TOKEN_FILE = join(homedir(), '.codefid', 'bridge-token');

function loadToken() {
  const fromEnv = process.env.CODEFID_BRIDGE_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  try {
    const saved = readFileSync(TOKEN_FILE, 'utf8').trim();
    if (saved) {
      chmodSync(TOKEN_FILE, 0o600);
      return saved;
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const token = randomBytes(24).toString('base64url');
  mkdirSync(dirname(TOKEN_FILE), { recursive: true, mode: 0o700 });
  writeFileSync(TOKEN_FILE, `${token}\n`, { mode: 0o600 });
  return token;
}

const TOKEN = loadToken();
const sha256 = (value) => createHash('sha256').update(value).digest();
const EXPECTED_AUTH = sha256(`Bearer ${TOKEN}`);

function isAuthorized(req) {
  return timingSafeEqual(sha256(req.headers.authorization || ''), EXPECTED_AUTH);
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

async function detectCliTools() {
  const isAvailable = async (command) => {
    try {
      await execAsync(command);
      return true;
    } catch {
      return false;
    }
  };
  const [antigravityCli, claudeCli, gitCli, firebaseCli] = await Promise.all([
    isAvailable('which agy || which antigravity'),
    isAvailable('which claude'),
    isAvailable('which git'),
    isAvailable('which firebase')
  ]);
  return {
    antigravityCli,
    claudeCli,
    gitCli,
    firebaseCli,
    nodeVersion: process.version
  };
}

const server = http.createServer(async (req, res) => {
  setCors(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (!isAuthorized(req)) {
    const error =
      'Token del bridge mancante o errato: copia in "API & Bridge" quello mostrato all\'avvio di npm run bridge.';
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error, stderr: error }));
    return;
  }

  const url = new URL(req.url || '/', `http://localhost:${PORT}`);

  if (req.method === 'GET' && url.pathname === '/api/health') {
    const tools = await detectCliTools();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        service: 'CodeFID Agent Bridge',
        timestamp: new Date().toISOString(),
        tools
      })
    );
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/exec') {
    let body = '';
    for await (const chunk of req) body += chunk;
    try {
      const { command } = JSON.parse(body || '{}');
      if (!command || typeof command !== 'string') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Missing command' }));
        return;
      }
      const { stdout, stderr } = await execAsync(command, {
        cwd: process.cwd(),
        timeout: 25000
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, stdout, stderr }));
    } catch (err) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: false,
          stdout: err.stdout || '',
          stderr: err.stderr || err.message || 'Command failed'
        })
      );
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

/**
 * Runs `tailscale serve` in the foreground: sharing stops together with the bridge and no
 * permanent Tailscale configuration is left behind.
 */
async function startTailscaleServe() {
  let hostname;
  try {
    const { stdout } = await execAsync('tailscale status --json --peers=false');
    const status = JSON.parse(stdout);
    if (status.BackendState !== 'Running') throw new Error('Tailscale non è connesso');
    hostname = status.Self.DNSName.replace(/\.$/, '');
  } catch (err) {
    console.error(`[CodeFID Bridge] Tailscale non disponibile: ${err.message}`);
    process.exit(1);
  }

  console.log(`[CodeFID Bridge] URL da inserire in "API & Bridge": https://${hostname}`);
  console.log(
    '[CodeFID Bridge] Se qui sotto appare un link, aprilo per attivare HTTPS su Tailscale (solo la prima volta).'
  );
  const tunnel = spawn('tailscale', ['serve', '--https=443', `http://127.0.0.1:${PORT}`], {
    stdio: ['ignore', 'inherit', 'inherit']
  });
  const stop = () => {
    tunnel.kill();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('SIGHUP', stop);
  tunnel.on('error', (err) => {
    console.error(`[CodeFID Bridge] Impossibile avviare tailscale serve: ${err.message}`);
    process.exit(1);
  });
  tunnel.on('exit', (code) => {
    console.error(`[CodeFID Bridge] tailscale serve è terminato (codice ${code}): bridge fermato.`);
    process.exit(1);
  });
}

server.listen(PORT, HOST, () => {
  console.log(`[CodeFID Bridge] Listening on http://${HOST}:${PORT}`);
  console.log(`[CodeFID Bridge] Token di accesso (incollalo in "API & Bridge"): ${TOKEN}`);
  if (USE_TAILSCALE) void startTailscaleServe();
});
