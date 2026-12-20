import { spawnSync } from 'node:child_process'
import { createPrivateKey, randomBytes, X509Certificate } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, networkInterfaces } from 'node:os'
import { join } from 'node:path'

export interface MobileDevSetup {
  address: string
  netmask: string
  cert: Buffer
  key: Buffer
  password: string
  passwordPath: string
}

/** Never guess between networks or accept an address not assigned to this computer. */
export function selectLanAddress(preference: string | undefined, interfaces = networkInterfaces()) {
  const candidates = Object.entries(interfaces).flatMap(([name, addresses]) => {
    if (
      !preference && /^(docker|br-|veth|virbr|tun|tap|wg|utun|vEthernet|vmnet|vboxnet)/i.test(name)
    ) return []
    return (addresses ?? []).filter(({ address, family, internal }) =>
      family === 'IPv4' && !internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)
      && (!preference || address === preference)
    )
  })
  return candidates.length === 1 ? candidates[0] : undefined
}

function readCertificate(certPath: string, keyPath: string, address: string, ca: X509Certificate) {
  if (!existsSync(certPath) || !existsSync(keyPath)) return
  const cert = readFileSync(certPath)
  const key = readFileSync(keyPath)
  const leaf = new X509Certificate(cert)
  if (
    leaf.validToDate.getTime() > Date.now() + 86_400_000 && leaf.checkIP(address)
    && leaf.checkIP('127.0.0.1') && leaf.checkHost('localhost') && leaf.verify(ca.publicKey)
    && leaf.checkPrivateKey(createPrivateKey(key))
  ) return { cert, key }
}

/** Use an existing mkcert authority only. Installing trust is always a manual step. */
export function prepareMobileDev(): MobileDevSetup | undefined {
  const preference = process.env.PI_LIVECRAFT_LAN_IP
  if (preference === 'off') return
  const lan = selectLanAddress(preference)
  if (!lan) {
    console.warn(
      'Local only: set PI_LIVECRAFT_LAN_IP to one private IPv4 address on this computer.',
    )
    return
  }
  try {
    const root = spawnSync('mkcert', ['-CAROOT'], { encoding: 'utf8' })
    const caPath = root.status === 0 && root.stdout.trim() && join(root.stdout.trim(), 'rootCA.pem')
    if (!caPath || !existsSync(caPath)) {
      console.warn('Local only: install mkcert and run mkcert -install to enable mobile HTTPS.')
      return
    }
    const ca = new X509Certificate(readFileSync(caPath))
    const directory = join(homedir(), '.pi-livecraft', 'https')
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const certPath = join(directory, 'cert.pem')
    const keyPath = join(directory, 'key.pem')
    const passwordPath = join(directory, 'password')
    const { address, netmask } = lan
    let tls = readCertificate(certPath, keyPath, address, ca)
    if (!tls) {
      const result = spawnSync('mkcert', [
        '-cert-file',
        certPath,
        '-key-file',
        keyPath,
        'localhost',
        '127.0.0.1',
        address,
      ])
      if (result.status !== 0) throw new Error('Certificate generation failed')
      tls = readCertificate(certPath, keyPath, address, ca)
      if (!tls) throw new Error('Invalid certificate')
    }
    if (!existsSync(passwordPath)) {
      writeFileSync(passwordPath, randomBytes(18).toString('base64url') + '\n', {
        flag: 'wx',
        mode: 0o600,
      })
    }
    const password = readFileSync(passwordPath, 'utf8').trim()
    if (password.length < 16 || /[^\x21-\x7e]/.test(password)) {
      console.warn(
        `Local only: use at least 16 printable ASCII characters without spaces in ${passwordPath}.`,
      )
      return
    }
    return { address, netmask, ...tls, password, passwordPath }
  } catch {
    console.warn('Local only: check mkcert and the files in ~/.pi-livecraft/https.')
    return
  }
}

export function printMobileUrl(setup: MobileDevSetup, port: number): void {
  const url = `https://${setup.address}:${port}/`
  console.log(`Mobile: ${url}\nUser: livecraft | Password file: ${setup.passwordPath}`)
  const qr = spawnSync('qrencode', ['-t', 'ANSIUTF8', url], { encoding: 'utf8' })
  const output = qr.status === 0
    ? qr
    : spawnSync('qrcode-terminal', [], { input: `${url}\n`, encoding: 'utf8' })
  if (output.status === 0) console.log(output.stdout)
}
