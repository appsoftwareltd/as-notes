import fc from 'fast-check';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HelpRequested, PublishError, parseArgs } from '../src/args.js';

/**
 * A setting that is passed over in silence is one the person believes they made. Every option
 * and every key of the config file is either understood or stops the run with a message that
 * names it: `"exclude": "private"` and `--exlude private` both used to publish the folder.
 *
 * Fixed seed and run count. `ARGS_FUZZ_RUNS` and `ARGS_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.ARGS_FUZZ_SEED;
    return { numRuns: Number(process.env.ARGS_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261207 : Number(seed) };
}

let dir: string;
let serial = 0;
beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'as-notes-args-test-'));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Parse a command line, as `process.argv` gives it. */
const parse = (...args: string[]) => parseArgs(['node', 'convert.js', ...args]);
/** Parse `--config` with a config file that holds the given text or object. */
function parseConfig(config: unknown, ...args: string[]) {
    const file = path.join(dir, `config-${serial++}.json`);
    fs.writeFileSync(file, typeof config === 'string' ? config : JSON.stringify(config));
    return parse('--config', file, ...args);
}
function messageOf(run: () => unknown): string {
    try {
        run();
    } catch (err) {
        expect(err).toBeInstanceOf(PublishError);
        return (err as Error).message;
    }
    throw new Error('Expected the settings to be refused');
}

describe('parseArgs: the command line', () => {
    it('reads every option', () => {
        const args = parse(
            '--input', 'notes', '--output', 'site', '--stylesheet', 'a.css', '--stylesheet', 'b.css', '--asset', 'logo.png',
            '--default-public', '--default-assets', '--layout', 'blog', '--layouts', 'l', '--includes', 'i', '--theme', 'dark', '--themes', 't',
            '--no-retina', '--base-url', '/docs/', '--include-drafts', '--exclude', 'private', '--exclude', 'old', '--static-dir', 'pages', '--site-title', 'My Site',
        );
        expect(args).toMatchObject({
            input: path.resolve('notes'), output: path.resolve('site'), stylesheets: ['a.css', 'b.css'], assets: ['logo.png'],
            defaultPublic: true, defaultAssets: true, layout: 'blog', layouts: 'l', includes: 'i', theme: 'dark', themes: 't',
            retina: false, baseUrl: '/docs', includeDrafts: true, exclude: ['private', 'old'], staticDir: 'pages', siteTitle: 'My Site',
        });
    });

    it('has retina on, the docs layout and the static directory by default', () => {
        expect(parse('--input', 'a', '--output', 'b')).toMatchObject({ retina: true, layout: 'docs', staticDir: 'static', defaultPublic: false, includeDrafts: false, exclude: [] });
        expect(parse('--input', 'a', '--output', 'b', '--no-retina', '--retina').retina).toBe(true);
    });

    it('takes an empty --static-dir as static pages turned off', () => {
        expect(parse('--input', 'a', '--output', 'b', '--static-dir', '').staticDir).toBe('');
    });

    it('refuses an option that is not one, and names it', () => {
        expect(messageOf(() => parse('--input', 'a', '--output', 'b', '--exlude', 'static'))).toContain('Unknown option: --exlude');
        expect(messageOf(() => parse('--input', 'a', '--output', 'b', '--default-pubic'))).toContain('Unknown option: --default-pubic');
        expect(messageOf(() => parse('--input', 'a', '--output', 'b', 'extra'))).toContain('Unexpected argument: extra');
    });

    it('refuses an option that has no value after it', () => {
        expect(messageOf(() => parse('--input', 'a', '--output'))).toContain('--output needs a value after it');
    });

    it('shows the options when the input or the output is missing, and for --help', () => {
        expect(messageOf(() => parse())).toContain('Usage: asnotes-publish');
        expect(messageOf(() => parse('--input', 'a'))).toContain('--site-title <text>');
        expect(() => parse('--help')).toThrow(HelpRequested);
    });

    it('refuses any option that is not one', () => {
        const KNOWN = ['input', 'output', 'config', 'stylesheet', 'asset', 'layout', 'layouts', 'includes', 'themes', 'theme', 'base-url', 'exclude', 'static-dir', 'site-title', 'default-public', 'default-assets', 'retina', 'no-retina', 'include-drafts', 'help'];
        const word = fc.stringMatching(/^[a-z]{1,8}(-[a-z]{1,8})?$/).filter((w) => !KNOWN.includes(w));
        fc.assert(
            fc.property(word, fc.constantFrom('--', '-'), fc.integer({ min: 0, max: 2 }), (name, dashes, at) => {
                fc.pre(`${dashes}${name}` !== '-h');
                const line = ['--input', 'a', '--output', 'b', '--default-public'];
                line.splice(at * 2, 0, `${dashes}${name}`);
                expect(messageOf(() => parse(...line))).toContain(`Unknown option: ${dashes}${name}`);
            }),
            fuzz(300),
        );
    });
});

describe('parseArgs: the config file', () => {
    it('reads every setting, and lets the command line win', () => {
        const config = {
            inputDir: './notes', outputDir: './site', defaultPublic: true, defaultAssets: true, layout: 'blog', layouts: './l', includes: './i',
            theme: 'dark', themes: './t', baseUrl: '/docs/', retina: false, includeDrafts: true, stylesheets: ['a.css'], exclude: ['private'],
            siteTitle: 'Config Title', recentCount: 5, blogIndex: true, staticDir: 'pages',
        };
        expect(parseConfig(config)).toMatchObject({
            input: path.join(dir, 'notes'), output: path.join(dir, 'site'), defaultPublic: true, defaultAssets: true, layout: 'blog',
            layouts: path.join(dir, 'l'), includes: path.join(dir, 'i'), theme: 'dark', themes: path.join(dir, 't'), baseUrl: '/docs', retina: false,
            includeDrafts: true, stylesheets: ['a.css'], exclude: ['private'], siteTitle: 'Config Title', recentCount: 5, blogIndex: true, staticDir: 'pages',
        });
        expect(parseConfig(config, '--retina', '--site-title', 'Flag Title', '--exclude', 'other', '--static-dir', 's')).toMatchObject({
            retina: true, siteTitle: 'Flag Title', exclude: ['other'], staticDir: 's',
        });
    });

    it('takes an empty staticDir as static pages turned off, and null as not set', () => {
        expect(parseConfig({ outputDir: 'site', staticDir: '' }).staticDir).toBe('');
        expect(parseConfig({ outputDir: 'site', staticDir: null, defaultPublic: null }).staticDir).toBe('static');
    });

    it('refuses a value of the wrong type, and names the setting', () => {
        const message = messageOf(() => parseConfig({ outputDir: 'site', defaultPublic: 'false', includeDrafts: 'false', exclude: 'private' }));
        expect(message).toContain('"defaultPublic" must be true or false, not "false" (a string).');
        expect(message).toContain('"includeDrafts" must be true or false, not "false" (a string).');
        expect(message).toContain('"exclude" must be a list of text in quotes, such as ["one", "two"], not "private" (a string).');
        expect(messageOf(() => parseConfig({ outputDir: 'site', recentCount: 2.5 }))).toContain('"recentCount" must be a whole number');
        expect(messageOf(() => parseConfig({ outputDir: 'site', exclude: ['a', 3] }))).toContain('"exclude" must be a list of text');
    });

    it('refuses a key that is not a setting, and names it', () => {
        expect(messageOf(() => parseConfig({ outputDir: 'site', exlude: ['private'] }))).toContain('"exlude" is not a setting.');
        expect(parseConfig({ $schema: 'https://example.com/schema.json', outputDir: 'site' }).output).toBe(path.join(dir, 'site'));
    });

    it('refuses a file that is missing, is not JSON or is not an object', () => {
        expect(messageOf(() => parse('--config', path.join(dir, 'none.json')))).toContain('Config file not found');
        expect(messageOf(() => parseConfig('{ not json'))).toContain('Invalid JSON in config file');
        expect(messageOf(() => parseConfig('[1, 2]'))).toContain('must contain a JSON object');
    });

    const SETTINGS: Record<string, 'boolean' | 'string' | 'count' | 'strings'> = {
        inputDir: 'string', outputDir: 'string', defaultPublic: 'boolean', defaultAssets: 'boolean', layout: 'string', layouts: 'string', includes: 'string',
        theme: 'string', themes: 'string', baseUrl: 'string', retina: 'boolean', includeDrafts: 'boolean', stylesheets: 'strings', exclude: 'strings',
        siteTitle: 'string', recentCount: 'count', blogIndex: 'boolean', staticDir: 'string',
    };
    const values = {
        boolean: fc.boolean(),
        string: fc.constantFrom('', 'docs', 'My Site', './folder', 'false'),
        count: fc.nat({ max: 20 }),
        strings: fc.array(fc.constantFrom('private', 'old', 'a.css'), { maxLength: 3 }),
    };
    const setting = fc.constantFrom(...Object.keys(SETTINGS));

    it('accepts every setting with a value of its type', () => {
        fc.assert(
            fc.property(setting.chain((key) => fc.tuple(fc.constant(key), values[SETTINGS[key]!])), ([key, value]) => {
                expect(() => parseConfig({ [key]: value }, '--output', 'site')).not.toThrow();
            }),
            fuzz(200),
        );
    });

    it('refuses every setting with a value of another type, and names it', () => {
        const wrong = setting.chain((key) => {
            const others = (Object.keys(values) as (keyof typeof values)[]).filter((kind) => kind !== SETTINGS[key]);
            const value = fc.oneof(
                ...others.map((kind) => values[kind] as fc.Arbitrary<unknown>),
                fc.constantFrom<unknown>({}, { nested: true }, -1, 1.5, [1], [true], ['ok', 2], 'true', '3'),
            );
            return fc.tuple(fc.constant(key), value);
        });
        fc.assert(
            fc.property(wrong, ([key, value]) => {
                const kind = SETTINGS[key]!;
                // What is a value of the right type after all
                fc.pre(!(kind === 'string' && typeof value === 'string'));
                fc.pre(!(kind === 'count' && typeof value === 'number' && Number.isInteger(value) && value >= 0));
                fc.pre(!(kind === 'strings' && Array.isArray(value) && value.every((item) => typeof item === 'string')));
                expect(messageOf(() => parseConfig({ outputDir: 'site', [key]: value }))).toContain(`"${key}" must be`);
            }),
            fuzz(500),
        );
    });

    it('refuses every key that is not a setting', () => {
        const key = fc.oneof(fc.stringMatching(/^[a-zA-Z]{1,12}$/), fc.constantFrom('DefaultPublic', 'defaultpublic', 'default-public', 'excludes', 'static_dir', 'title'));
        fc.assert(
            fc.property(key, fc.oneof(fc.boolean(), fc.string(), fc.constant([])), (name, value) => {
                fc.pre(!Object.hasOwn(SETTINGS, name));
                expect(messageOf(() => parseConfig({ outputDir: 'site', [name]: value }))).toContain(`"${name}" is not a setting.`);
            }),
            fuzz(300),
        );
    });
});
