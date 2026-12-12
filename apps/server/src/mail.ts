// Sends an email through Gmail (free) with an app password: smtp.gmail.com, port 465, TLS.
// A tiny SMTP client, so Nuskha HQ needs no extra package.
import tls from 'node:tls';

export interface MailAccount { user: string; password: string; host?: string; port?: number }

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const header = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);

export function sendMail(acc: MailAccount, to: string, subject: string, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host: acc.host ?? 'smtp.gmail.com', port: acc.port ?? 465, servername: acc.host ?? 'smtp.gmail.com' });
    sock.setTimeout(20_000, () => { sock.destroy(); reject(new Error('The mail server did not answer')); });
    let buf = '';
    const steps: Array<[string | null, number]> = [
      [null, 220],
      ['EHLO nuskha-hq', 250],
      ['AUTH LOGIN', 334],
      [b64(acc.user), 334],
      [b64(acc.password), 235],
      [`MAIL FROM:<${acc.user}>`, 250],
      [`RCPT TO:<${to}>`, 250],
      ['DATA', 354],
      [[
        `From: Nuskha HQ <${acc.user}>`, `To: <${to}>`, `Subject: ${header(subject)}`, `Date: ${new Date().toUTCString()}`,
        'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
        (b64(text).match(/.{1,76}/g) ?? []).join('\r\n'), '.',
      ].join('\r\n'), 250],
      ['QUIT', 221],
    ];
    let i = 0;
    const next = () => { const cmd = steps[i]?.[0]; if (cmd != null) sock.write(`${cmd}\r\n`); };
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      // A reply is complete when its last line has a space after the code ("250 OK").
      const lines = buf.split('\r\n').filter(Boolean);
      const last = lines[lines.length - 1];
      if (!last || !/^\d{3} /.test(last) || !buf.endsWith('\r\n')) return;
      buf = '';
      const code = Number(last.slice(0, 3));
      const want = steps[i]?.[1];
      if (code !== want) {
        sock.destroy();
        reject(new Error(code === 535 ? 'Gmail refused the sign-in: check the email and the 16-letter app password' : `Mail server said: ${last.slice(0, 200)}`));
        return;
      }
      i += 1;
      if (i >= steps.length) { sock.end(); resolve(); return; }
      next();
    });
    sock.on('error', (e) => reject(new Error(`Could not reach the mail server: ${e.message}`)));
  });
}
