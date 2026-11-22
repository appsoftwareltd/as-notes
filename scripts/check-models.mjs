#!/usr/bin/env node
/**
 * Check the formal models under spec/ with TLC, the TLA+ model checker (`npm run check:models --`).
 *
 * Each folder under spec/ holds one model: `<Name>.tla`, `<Name>.cfg` for the system as built,
 * and `broken/*.cfg`, each of which turns one rule off. The built configuration must pass, and so
 * must any other `*.cfg` beside it, which is a second system built on the same model. Each
 * broken one must fail on the invariant its first line names ("Expected to violate <Invariant>"),
 * which shows the invariant is able to fail and so says something when it holds. A folder may also
 * hold `bugs/*.cfg`: the system as built under a condition where a known bug shows, each failing on
 * the invariant its first line names. It is reported as a known bug while it fails, and the check
 * fails once it passes, so the configuration is folded into the built one when the bug is fixed.
 *
 * TLC is not an npm package. `tlc` must be on the PATH (nixpkgs `tlaplus`), or TLC_COMMAND must
 * hold a command that runs it, such as `java -cp /path/to/tla2tools.jar tlc2.TLC`. The check is
 * run by hand and by agents after a change to a modelled protocol. It is not part of CI,
 * because CI has no TLC.
 *
 *   npm run check:models --                      every model
 *   npm run check:models -- live-index   one folder
 *   npm run check:models -- --trace bugs/EditThenDelete.cfg live-index
 *                                          print TLC's whole output for one configuration
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const specRoot = join(dirname(fileURLToPath(import.meta.url)), '..', 'spec')
const args = process.argv.slice(2)
const traceAt = args.indexOf('--trace')
const traceConfig = traceAt >= 0 ? args.splice(traceAt, 2)[1] : null
const only = args[0] ?? null

const command = (process.env.TLC_COMMAND ?? 'tlc').split(' ')
const probe = spawnSync(command[0], [...command.slice(1), '-h'], { encoding: 'utf8' })
if (probe.error) {
    console.error(
        `TLC was not found (tried "${command.join(' ')}").\n` +
            'Install the TLA+ tools so `tlc` is on the PATH (nixpkgs: tlaplus), or set TLC_COMMAND,\n' +
            'for example TLC_COMMAND="java -cp /path/to/tla2tools.jar tlc2.TLC".',
    )
    process.exit(2)
}

/** Run TLC on one configuration and say which invariant or property, if any, it found violated. */
function run(folder, module, config, expected = null) {
    // TLC writes its state files beside the model unless told otherwise.
    const metadir = mkdtempSync(join(tmpdir(), 'as-notes-tlc-'))
    try {
        const result = spawnSync(command[0], [...command.slice(1), '-config', config, '-metadir', metadir, '-workers', 'auto', `${module}.tla`], {
            cwd: folder,
            encoding: 'utf8',
            maxBuffer: 64 * 1024 * 1024,
        })
        const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
        let violated = /Error: (?:Invariant|Action property|Temporal property) (\w+) is violated/.exec(output)?.[1] ?? null
        // A broken liveness property ("something good happens in the end") is reported without its
        // name. It is one of the PROPERTIES the configuration lists, so name the one expected when
        // it is listed there.
        if (!violated && /Temporal properties were violated/.test(output)) {
            const listed = readFileSync(join(folder, config), 'utf8').split(/^PROPERTIES\s*$/m)[1]?.match(/^\s+(\w+)/gm)?.map((l) => l.trim()) ?? []
            violated = listed.includes(expected) ? expected : `one of ${listed.join(', ') || 'its properties'}`
        }
        const passed = /Model checking completed\. No error has been found\./.test(output)
        // The summary line at the end, not a progress line, which writes numbers with commas.
        const states = /^\d+ states generated, (\d+) distinct states found/m.exec(output)?.[1] ?? '?'
        return { output, violated, passed, states }
    } finally {
        rmSync(metadir, { recursive: true, force: true })
    }
}

let failures = 0
for (const name of readdirSync(specRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    if (only && name !== only) continue
    const folder = join(specRoot, name)
    const module = readdirSync(folder).find((f) => f.endsWith('.tla'))?.replace(/\.tla$/, '')
    if (!module) continue

    if (traceConfig) {
        process.stdout.write(run(folder, module, traceConfig).output)
        continue
    }

    // `<Name>.cfg` first, then any other configuration beside it: a second system built on the
    // same model (a proposed fix beside the system as built, say), which must pass as well.
    const builtConfigs = [`${module}.cfg`, ...readdirSync(folder).filter((f) => f.endsWith('.cfg') && f !== `${module}.cfg`).sort()]
    for (const config of builtConfigs) {
        const label = config === `${module}.cfg` ? name : `${name}/${config}`
        const built = run(folder, module, config)
        if (built.passed) {
            console.log(`ok    ${label}: every invariant holds in ${built.states} states`)
        } else {
            failures++
            console.log(`FAIL  ${label}: ${built.violated ? `${built.violated} is violated` : 'TLC did not finish'}`)
            process.stdout.write(built.output)
        }
    }

    const brokenDir = join(folder, 'broken')
    for (const file of existsSync(brokenDir) ? readdirSync(brokenDir).filter((f) => f.endsWith('.cfg')).sort() : []) {
        const expected = /Expected to violate (\w+)/.exec(readFileSync(join(brokenDir, file), 'utf8'))?.[1]
        const broken = run(folder, module, join('broken', file), expected)
        if (expected && broken.violated === expected) {
            console.log(`ok    ${name}/broken/${file}: violates ${expected}, as it must`)
        } else {
            failures++
            console.log(`FAIL  ${name}/broken/${file}: expected a violation of ${expected ?? '(nothing named on its first line)'}, got ${broken.violated ?? (broken.passed ? 'no violation' : 'no result')}`)
            if (!broken.passed && !broken.violated) process.stdout.write(broken.output)
        }
    }

    const bugsDir = join(folder, 'bugs')
    for (const file of existsSync(bugsDir) ? readdirSync(bugsDir).filter((f) => f.endsWith('.cfg')).sort() : []) {
        const expected = /Expected to violate (\w+)/.exec(readFileSync(join(bugsDir, file), 'utf8'))?.[1]
        const bug = run(folder, module, join('bugs', file), expected)
        if (expected && bug.violated === expected) {
            console.log(`known ${name}/bugs/${file}: still violates ${expected}`)
        } else {
            failures++
            console.log(`FAIL  ${name}/bugs/${file}: the known bug no longer shows (${bug.violated ?? (bug.passed ? 'no violation' : 'no result')}); fold it into the built configuration`)
            if (!bug.passed && !bug.violated) process.stdout.write(bug.output)
        }
    }
}
process.exit(failures ? 1 : 0)
