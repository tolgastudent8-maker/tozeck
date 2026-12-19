// Commands people paste into their own terminal to sign without this repository.
// They create the file themselves, because copied text easily loses or changes line breaks.
import { NAME } from './brand.ts';

export interface SignCommands {
  /** bash and zsh */
  posix: string;
  /** Windows PowerShell 5.1 and PowerShell 7 */
  powershell: string;
  /** Any shell, for a downloaded file in the current folder. */
  file: string;
}

/** `text` only holds the product name, hex and Stellar addresses, so it needs no escaping. */
export function signCommands(text: string, fileName: string, key?: string): SignCommands {
  const lines = text.slice(0, -1).split('\n');
  if (!text.endsWith('\n') || !lines.every((l) => /^[A-Za-z0-9:-]+$/.test(l))) throw new Error('unexpected text');
  const posixKey = key ? `"${key}"` : '~/.ssh/id_ed25519';
  const windowsKey = `"${key ?? '$HOME\\.ssh\\id_ed25519'}"`;
  const sign = (keyPath: string, file: string) => `ssh-keygen -Y sign -n ${NAME} -f ${keyPath} ${file}`;
  return {
    posix: `printf '%s\\n' ${lines.map((l) => `'${l}'`).join(' ')} > ${fileName} && ${sign(posixKey, fileName)} && cat ${fileName}.sig`,
    powershell: `$f = "$env:TEMP\\${fileName}"; [IO.File]::WriteAllText($f, "${lines.map((l) => `${l}\`n`).join('')}"); ${sign(windowsKey, '$f')}; Get-Content "$f.sig"`,
    file: sign('<path of your SSH key>', fileName),
  };
}
