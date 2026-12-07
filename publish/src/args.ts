import * as fs from 'fs';
import * as path from 'path';

/**
 * A run that cannot go on because of what it was given: a setting that cannot be understood, a
 * page whose `public` cannot be read, an output folder that must not be emptied. The message is
 * for the person who started the run and says what to change. Nothing has been written when it
 * is thrown.
 */
export class PublishError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'PublishError';
    }
}

/** Thrown for `--help`: the usage text is the message, and the run ends without an error. */
export class HelpRequested extends Error {}

export interface CliArgs {
    input: string;
    output: string;
    config: string;
    stylesheets: string[];
    assets: string[];
    exclude: string[];
    defaultPublic: boolean;
    defaultAssets: boolean;
    layout: string;
    layouts: string;
    includes: string;
    theme: string;
    themes: string;
    retina: boolean;
    baseUrl: string;
    includeDrafts: boolean;
    siteTitle: string;
    recentCount: number;
    blogIndex: boolean;
    staticDir: string;
}

export const DEFAULT_EXCLUDES = ['templates', 'node_modules'];

/** What each key of the config file must hold. A key that is not here is not a setting. */
const CONFIG_KEYS: Record<string, 'boolean' | 'string' | 'count' | 'strings'> = {
    inputDir: 'string',
    outputDir: 'string',
    defaultPublic: 'boolean',
    defaultAssets: 'boolean',
    layout: 'string',
    layouts: 'string',
    includes: 'string',
    theme: 'string',
    themes: 'string',
    baseUrl: 'string',
    retina: 'boolean',
    includeDrafts: 'boolean',
    stylesheets: 'strings',
    exclude: 'strings',
    siteTitle: 'string',
    recentCount: 'count',
    blogIndex: 'boolean',
    staticDir: 'string',
};

interface PublishConfig {
    inputDir?: string;
    defaultPublic?: boolean;
    defaultAssets?: boolean;
    layout?: string;
    layouts?: string;
    includes?: string;
    theme?: string;
    themes?: string;
    baseUrl?: string;
    retina?: boolean;
    includeDrafts?: boolean;
    stylesheets?: string[];
    exclude?: string[];
    outputDir?: string;
    siteTitle?: string;
    recentCount?: number;
    blogIndex?: boolean;
    staticDir?: string;
}

/** A value as it is shown in a message: `"false" (a string)`, `3 (a number)`. */
function describe(value: unknown): string {
    const kind = Array.isArray(value) ? 'a list' : value === null ? 'null' : typeof value === 'object' ? 'an object' : `a ${typeof value}`;
    return `${JSON.stringify(value)} (${kind})`;
}

/**
 * The config file as an object whose every key is a known setting of the right type.
 *
 * A setting that cannot be understood stops the run. `"defaultPublic": "false"` used to count
 * as true, and `"exclude": "private"` was passed over, so the folder was published.
 * A key set to null is a setting that is not set.
 */
function loadConfigFile(configPath: string): PublishConfig {
    const resolved = path.resolve(configPath);
    if (!fs.existsSync(resolved)) {
        throw new PublishError(`Config file not found: ${resolved}`);
    }
    const raw = fs.readFileSync(resolved, 'utf-8');
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (err) {
        throw new PublishError(`Invalid JSON in config file: ${resolved} (${(err as Error).message})`);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new PublishError(`Config file must contain a JSON object: ${resolved}`);
    }

    const problems: string[] = [];
    const config: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(parsed)) {
        if (key === '$schema') continue;
        if (!Object.hasOwn(CONFIG_KEYS, key)) {
            problems.push(`"${key}" is not a setting. The settings are: ${Object.keys(CONFIG_KEYS).join(', ')}.`);
            continue;
        }
        if (value === null) continue;
        const kind = CONFIG_KEYS[key]!;
        if (kind === 'boolean' && typeof value !== 'boolean') {
            problems.push(`"${key}" must be true or false, not ${describe(value)}.`);
        } else if (kind === 'string' && typeof value !== 'string') {
            problems.push(`"${key}" must be text in quotes, not ${describe(value)}.`);
        } else if (kind === 'count' && !(typeof value === 'number' && Number.isInteger(value) && value >= 0)) {
            problems.push(`"${key}" must be a whole number, 0 or more, not ${describe(value)}.`);
        } else if (kind === 'strings' && !(Array.isArray(value) && value.every(item => typeof item === 'string'))) {
            problems.push(`"${key}" must be a list of text in quotes, such as ["one", "two"], not ${describe(value)}.`);
        } else {
            config[key] = value;
        }
    }
    if (problems.length > 0) {
        throw new PublishError(`The config file ${resolved} cannot be used:\n${problems.map(p => `  ${p}`).join('\n')}`);
    }
    return config as PublishConfig;
}

export function usage(): string {
    return [
        'Usage: asnotes-publish --input <dir> --output <dir> [options]',
        '       asnotes-publish --config <file> [options]',
        '',
        'Options:',
        '  --config <file>           Load settings from a JSON config file',
        '  --stylesheet <url|file>   Add a stylesheet (repeatable)',
        '  --asset <file>            Copy an asset file to output (repeatable)',
        '  --default-public          Treat pages as public unless public: false',
        '  --default-assets          Copy referenced assets unless assets: false',
        '  --layout <name>           Layout template: docs, blog, minimal (default: docs)',
        '  --layouts <path>          Directory containing layout template files',
        '  --includes <path>         Directory for custom headers and footers',
        '  --theme <name>            Built-in CSS theme name',
        '  --themes <path>           Directory containing custom theme CSS files',
        '  --retina                  Enable retina image sizing (on by default)',
        '  --no-retina               Disable retina image sizing',
        '  --base-url <prefix>       URL path prefix for links/assets',
        '  --include-drafts          Include pages with draft: true',
        '  --exclude <dirname>       Exclude a directory from scanning (repeatable)',
        '  --static-dir <dirname>    Directory for static pages/files (relative to input)',
        '  --site-title <text>       Site title shown in the header',
        '  --help                    Show this text',
        '',
        'When --config is used, --input defaults to the config file\'s directory.',
        'CLI flags override config file values.',
        '',
        'Default excluded directories: ' + DEFAULT_EXCLUDES.join(', ') + ', and any whose name starts with a dot',
    ].join('\n');
}

/** Options that take the next argument as their value. */
const VALUE_FLAGS = new Set([
    '--input', '--output', '--config', '--stylesheet', '--asset', '--layout', '--layouts', '--includes',
    '--themes', '--theme', '--base-url', '--exclude', '--static-dir', '--site-title',
]);
/** Options that stand alone. */
const SWITCH_FLAGS = new Set(['--default-public', '--default-assets', '--retina', '--no-retina', '--include-drafts']);

/**
 * Read the command line (as `process.argv`: the options start at index 2) and the config file
 * it names.
 *
 * @throws PublishError for an option that is not one, an option without its value, a config
 * file that cannot be used, or no input or output folder. An option that is passed over in
 * silence is a setting the person believes they made: `--exlude private` published the folder.
 */
export function parseArgs(argv: string[]): CliArgs {
    let input = '';
    let output = '';
    let config = '';
    const stylesheets: string[] = [];
    const assets: string[] = [];
    const exclude: string[] = [];
    let defaultPublic = false;
    let defaultAssets = false;
    let layout = '';
    let layouts = '';
    let includes = '';
    let theme = '';
    let themes = '';
    let retina = true;
    let baseUrl = '';
    let includeDrafts = false;
    let siteTitle = '';
    let recentCount = 3;
    let blogIndex = false;
    let staticDir = 'static';

    // Track which flags were explicitly set on the CLI
    const cliSet = new Set<string>();

    for (let i = 2; i < argv.length; i++) {
        const flag = argv[i]!;
        if (flag === '--help' || flag === '-h') {
            throw new HelpRequested(usage());
        }
        if (SWITCH_FLAGS.has(flag)) {
            if (flag === '--default-public') { defaultPublic = true; cliSet.add('defaultPublic'); }
            else if (flag === '--default-assets') { defaultAssets = true; cliSet.add('defaultAssets'); }
            else if (flag === '--retina') { retina = true; cliSet.add('retina'); }
            else if (flag === '--no-retina') { retina = false; cliSet.add('retina'); }
            else if (flag === '--include-drafts') { includeDrafts = true; cliSet.add('includeDrafts'); }
            continue;
        }
        if (!VALUE_FLAGS.has(flag)) {
            const what = flag.startsWith('-') ? `Unknown option: ${flag}` : `Unexpected argument: ${flag}`;
            throw new PublishError(`${what}\nRun asnotes-publish --help to see the options.`);
        }
        if (i + 1 >= argv.length) {
            throw new PublishError(`${flag} needs a value after it.\nRun asnotes-publish --help to see the options.`);
        }
        const value = argv[++i]!;
        if (flag === '--input') { input = value; cliSet.add('input'); }
        else if (flag === '--output') { output = value; cliSet.add('output'); }
        else if (flag === '--config') { config = value; }
        else if (flag === '--stylesheet') { stylesheets.push(value); cliSet.add('stylesheets'); }
        else if (flag === '--asset') { assets.push(value); }
        else if (flag === '--layout') { layout = value; cliSet.add('layout'); }
        else if (flag === '--layouts') { layouts = value; cliSet.add('layouts'); }
        else if (flag === '--includes') { includes = value; cliSet.add('includes'); }
        else if (flag === '--themes') { themes = value; cliSet.add('themes'); }
        else if (flag === '--theme') { theme = value; cliSet.add('theme'); }
        else if (flag === '--base-url') { baseUrl = value.replace(/\/+$/, ''); cliSet.add('baseUrl'); }
        else if (flag === '--exclude') { exclude.push(value); cliSet.add('exclude'); }
        else if (flag === '--static-dir') { staticDir = value; cliSet.add('staticDir'); }
        else if (flag === '--site-title') { siteTitle = value; cliSet.add('siteTitle'); }
    }

    // Merge config file values (CLI flags take precedence)
    if (config) {
        const configDir = path.dirname(path.resolve(config));
        const cfg = loadConfigFile(config);

        if (!cliSet.has('defaultPublic') && cfg.defaultPublic != null) defaultPublic = cfg.defaultPublic;
        if (!cliSet.has('defaultAssets') && cfg.defaultAssets != null) defaultAssets = cfg.defaultAssets;
        if (!cliSet.has('layout') && cfg.layout) layout = cfg.layout;
        if (!cliSet.has('theme') && cfg.theme) theme = cfg.theme;
        if (!cliSet.has('baseUrl') && cfg.baseUrl != null) baseUrl = cfg.baseUrl.replace(/\/+$/, '');
        if (!cliSet.has('retina') && cfg.retina != null) retina = cfg.retina;
        if (!cliSet.has('includeDrafts') && cfg.includeDrafts != null) includeDrafts = cfg.includeDrafts;
        if (!cliSet.has('siteTitle') && cfg.siteTitle) siteTitle = cfg.siteTitle;
        if (cfg.recentCount != null) recentCount = cfg.recentCount;
        if (cfg.blogIndex != null) blogIndex = cfg.blogIndex;
        if (!cliSet.has('stylesheets') && cfg.stylesheets) stylesheets.push(...cfg.stylesheets);
        if (!cliSet.has('exclude') && cfg.exclude) exclude.push(...cfg.exclude);
        if (!cliSet.has('layouts') && cfg.layouts) layouts = path.resolve(configDir, cfg.layouts);
        if (!cliSet.has('themes') && cfg.themes) themes = path.resolve(configDir, cfg.themes);
        if (!cliSet.has('includes') && cfg.includes) includes = path.resolve(configDir, cfg.includes);
        // An empty staticDir is a setting: it turns static pages off
        if (!cliSet.has('staticDir') && cfg.staticDir != null) staticDir = cfg.staticDir;

        // Default --input to config's inputDir (resolved relative to config dir), then config file's parent directory
        if (!input && cfg.inputDir) input = path.resolve(configDir, cfg.inputDir);
        if (!input) input = configDir;
        // Default --output from config outputDir (resolved relative to config dir)
        if (!output && cfg.outputDir) output = path.resolve(configDir, cfg.outputDir);
    }

    // Apply default layout when neither CLI nor config set it
    if (!layout) layout = 'docs';

    if (!input || !output) {
        throw new PublishError(usage());
    }

    return { input: path.resolve(input), output: path.resolve(output), config, stylesheets, assets, exclude, defaultPublic, defaultAssets, layout, layouts, includes, theme, themes, retina, baseUrl, includeDrafts, siteTitle, recentCount, blogIndex, staticDir };
}
