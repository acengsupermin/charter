// Shared argument parsing for the deploy/identity scripts. Both sign with the
// identity key, so a flag they do not know must never be silently dropped: a
// typoed --dry-run would otherwise become a real send (register mints a second
// listing, set-uri moves the URI). Refuses an unknown flag, or an extra
// positional argument, with usage and exit 2 — before the caller reads the key
// file or touches the RPC, so a preview that cannot be spelled never becomes
// a send. A --flag=value spelling is unknown unless listed exactly: --dry-run
// is known, --dry-run=true is not.

/**
 * Parse argv for one of the deploy/identity scripts.
 * @param {string[]} argv - process.argv.slice(2)
 * @param {{ usage: string, knownFlags: string[], positionalCount: number }} opts
 * @returns {{ flags: Set<string>, positionals: string[] }}
 */
export function parseIdentityArgs(argv, { usage, knownFlags, positionalCount }) {
  const known = new Set(knownFlags);
  const flags = new Set();
  const positionals = [];
  for (const arg of argv) {
    if (arg.startsWith('--')) {
      if (!known.has(arg)) {
        console.error(`unknown flag ${arg}`);
        console.error(`usage: ${usage}`);
        process.exit(2);
      }
      flags.add(arg);
    } else {
      positionals.push(arg);
    }
  }
  if (positionals.length > positionalCount) {
    console.error(`unexpected argument ${positionals[positionalCount]}`);
    console.error(`usage: ${usage}`);
    process.exit(2);
  }
  return { flags, positionals };
}
