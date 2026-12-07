import { describe, it, expect } from 'vitest';
import { FrontMatterService } from '../src/FrontMatterService.js';

describe('FrontMatterService — extractFrontMatter', () => {
    const service = new FrontMatterService();

    it('should extract front matter between --- fences', () => {
        const content = '---\ntitle: My Page\naliases: [A, B]\n---\n\n# Body';
        expect(service.extractFrontMatter(content)).toBe('title: My Page\naliases: [A, B]');
    });

    it('should return null when no front matter exists', () => {
        const content = '# Just a heading\n\nSome text.';
        expect(service.extractFrontMatter(content)).toBeNull();
    });

    it('should return null when file does not start with ---', () => {
        const content = 'Some text\n---\naliases: [A]\n---';
        expect(service.extractFrontMatter(content)).toBeNull();
    });

    it('should return null when closing fence is missing', () => {
        const content = '---\naliases: [A, B]\n';
        expect(service.extractFrontMatter(content)).toBeNull();
    });

    it('should handle empty front matter', () => {
        const content = '---\n---\n\nBody text.';
        expect(service.extractFrontMatter(content)).toBe('');
    });

    it('should handle Windows line endings', () => {
        const content = '---\r\ntitle: Test\r\n---\r\n\r\nBody';
        expect(service.extractFrontMatter(content)).toBe('title: Test');
    });
});

describe('FrontMatterService — parseAliases', () => {
    const service = new FrontMatterService();

    it('should parse list-style aliases', () => {
        const content = '---\naliases:\n  - Alias One\n  - Alias Two\n---\n\n# Page';
        expect(service.parseAliases(content)).toEqual(['Alias One', 'Alias Two']);
    });

    it('should parse inline array aliases', () => {
        const content = '---\naliases: [Alias One, Alias Two]\n---\n\n# Page';
        expect(service.parseAliases(content)).toEqual(['Alias One', 'Alias Two']);
    });

    it('should parse single inline alias', () => {
        const content = '---\naliases: My Alias\n---\n\n# Page';
        expect(service.parseAliases(content)).toEqual(['My Alias']);
    });

    it('should return empty array when no front matter', () => {
        const content = '# Just a page\n\nNo front matter here.';
        expect(service.parseAliases(content)).toEqual([]);
    });

    it('should return empty array when no aliases field', () => {
        const content = '---\ntitle: My Page\ntags: [foo]\n---\n\n# Page';
        expect(service.parseAliases(content)).toEqual([]);
    });

    it('should strip accidental [[ and ]] brackets', () => {
        const content = '---\naliases:\n  - "[[Bracketed Alias]]"\n  - Normal Alias\n---\n\n# Page';
        expect(service.parseAliases(content)).toEqual(['Bracketed Alias', 'Normal Alias']);
    });

    it('should strip brackets from inline array values', () => {
        const content = '---\naliases: [[[Alias A]], Alias B]\n---\n\n# Page';
        expect(service.parseAliases(content)).toEqual(['Alias A', 'Alias B']);
    });

    it('should handle empty aliases list', () => {
        const content = '---\naliases:\n---\n\n# Page';
        expect(service.parseAliases(content)).toEqual([]);
    });

    it('should handle empty inline array', () => {
        const content = '---\naliases: []\n---\n\n# Page';
        expect(service.parseAliases(content)).toEqual([]);
    });

    it('should strip surrounding quotes from alias values', () => {
        const content = '---\naliases:\n  - "Quoted Alias"\n  - \'Single Quoted\'\n---\n\n# Page';
        expect(service.parseAliases(content)).toEqual(['Quoted Alias', 'Single Quoted']);
    });

    it('should handle aliases with mixed whitespace', () => {
        const content = '---\naliases:   [  Alias A  ,  Alias B  ]\n---\n\n# Page';
        expect(service.parseAliases(content)).toEqual(['Alias A', 'Alias B']);
    });

    it('should handle aliases field with other fields around it', () => {
        const content = '---\ntitle: My Page\naliases:\n  - A1\n  - A2\ntags: [foo]\n---\n\n# Page';
        expect(service.parseAliases(content)).toEqual(['A1', 'A2']);
    });

    it('should stop list parsing at non-list line', () => {
        const content = '---\naliases:\n  - A1\n  - A2\ntitle: Next Field\n---\n\n# Page';
        expect(service.parseAliases(content)).toEqual(['A1', 'A2']);
    });
});

describe('FrontMatterService — updateAlias', () => {
    const service = new FrontMatterService();

    it('should update an alias in list format', () => {
        const content = '---\naliases:\n  - Old Alias\n  - Other\n---\n\n# Page';
        const result = service.updateAlias(content, 'Old Alias', 'New Alias');
        expect(result).toBe('---\naliases:\n  - New Alias\n  - Other\n---\n\n# Page');
    });

    it('should update an alias in inline array format', () => {
        const content = '---\naliases: [Old Alias, Other]\n---\n\n# Page';
        const result = service.updateAlias(content, 'Old Alias', 'New Alias');
        expect(result).toBe('---\naliases: [New Alias, Other]\n---\n\n# Page');
    });

    it('should update a single inline alias', () => {
        const content = '---\naliases: Old Alias\n---\n\n# Page';
        const result = service.updateAlias(content, 'Old Alias', 'New Alias');
        expect(result).toBe('---\naliases: New Alias\n---\n\n# Page');
    });

    it('should return null when alias not found', () => {
        const content = '---\naliases:\n  - Some Alias\n---\n\n# Page';
        const result = service.updateAlias(content, 'Nonexistent', 'New');
        expect(result).toBeNull();
    });

    it('should return null when no front matter', () => {
        const content = '# Just a page';
        const result = service.updateAlias(content, 'A', 'B');
        expect(result).toBeNull();
    });

    it('should return null when no aliases field', () => {
        const content = '---\ntitle: My Page\n---\n\n# Page';
        const result = service.updateAlias(content, 'A', 'B');
        expect(result).toBeNull();
    });

    it('should preserve surrounding content', () => {
        const content = '---\ntitle: My Page\naliases:\n  - Target\ntags: [foo]\n---\n\n# Body text here\n\nMore content.';
        const result = service.updateAlias(content, 'Target', 'Updated');
        expect(result).toBe('---\ntitle: My Page\naliases:\n  - Updated\ntags: [foo]\n---\n\n# Body text here\n\nMore content.');
    });
});

describe('FrontMatterService — stripFrontMatter', () => {
    const service = new FrontMatterService();

    it('should strip front matter and return remaining content', () => {
        const content = '---\ntitle: My Page\npublic: true\n---\n\n# Hello\n\nBody text.';
        expect(service.stripFrontMatter(content)).toBe('\n# Hello\n\nBody text.');
    });

    it('should return original content when no front matter', () => {
        const content = '# Just a heading\n\nSome text.';
        expect(service.stripFrontMatter(content)).toBe(content);
    });

    it('should return original content when closing fence is missing', () => {
        const content = '---\ntitle: My Page\n';
        expect(service.stripFrontMatter(content)).toBe(content);
    });

    it('should handle empty front matter', () => {
        const content = '---\n---\n\nBody text.';
        expect(service.stripFrontMatter(content)).toBe('\nBody text.');
    });

    it('should handle Windows line endings', () => {
        const content = '---\r\ntitle: Test\r\n---\r\n\r\nBody';
        // Line endings are normalised to \n during split/join
        expect(service.stripFrontMatter(content)).toBe('\nBody');
    });

    it('should handle content immediately after closing fence', () => {
        const content = '---\ntitle: Test\n---\n# Heading';
        expect(service.stripFrontMatter(content)).toBe('# Heading');
    });
});

describe('FrontMatterService — parseFrontMatterFields', () => {
    const service = new FrontMatterService();

    it('should parse public: true', () => {
        const content = '---\npublic: true\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content).public).toBe(true);
    });

    it('should parse public: false', () => {
        const content = '---\npublic: false\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content).public).toBe(false);
    });

    it('should parse public: yes/no', () => {
        expect(service.parseFrontMatterFields('---\npublic: yes\n---').public).toBe(true);
        expect(service.parseFrontMatterFields('---\npublic: no\n---').public).toBe(false);
    });

    it('should parse title field', () => {
        const content = '---\ntitle: My Custom Title\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content).title).toBe('My Custom Title');
    });

    it('should parse quoted title field', () => {
        const content = '---\ntitle: "My Quoted Title"\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content).title).toBe('My Quoted Title');
    });

    it('should parse order field as number', () => {
        const content = '---\norder: 5\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content).order).toBe(5);
    });

    it('should parse negative order', () => {
        const content = '---\norder: -1\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content).order).toBe(-1);
    });

    it('should return undefined for non-numeric order', () => {
        const content = '---\norder: abc\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content).order).toBeUndefined();
    });

    it('should parse description field', () => {
        const content = '---\ndescription: A brief description of the page\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content).description).toBe('A brief description of the page');
    });

    it('should parse layout field', () => {
        const content = '---\nlayout: blog\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content).layout).toBe('blog');
    });

    it('should parse assets: true', () => {
        const content = '---\nassets: true\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content).assets).toBe(true);
    });

    it('should parse retina: true', () => {
        const content = '---\nretina: true\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content).retina).toBe(true);
    });

    it('should parse draft: true', () => {
        const content = '---\ndraft: true\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content).draft).toBe(true);
    });

    it('should parse date field', () => {
        const content = '---\ndate: 2026-03-23\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content).date).toBe('2026-03-23');
    });

    it('should parse author field', () => {
        const content = '---\nauthor: Jane Doe\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content).author).toBe('Jane Doe');
    });

    it('should parse image field', () => {
        const content = '---\nimage: assets/images/hero.png\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content).image).toBe('assets/images/hero.png');
    });

    it('should parse aliases via parseFrontMatterFields', () => {
        const content = '---\naliases: [Alias A, Alias B]\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content).aliases).toEqual(['Alias A', 'Alias B']);
    });

    it('should parse aliases list style via parseFrontMatterFields', () => {
        const content = '---\naliases:\n  - Alias A\n  - Alias B\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content).aliases).toEqual(['Alias A', 'Alias B']);
    });

    it('should parse multiple fields together', () => {
        const content = '---\npublic: true\ntitle: My Page\norder: 3\ndescription: A description\nlayout: docs\ndate: 2026-01-15\n---\n\n# Page';
        const fields = service.parseFrontMatterFields(content);
        expect(fields.public).toBe(true);
        expect(fields.title).toBe('My Page');
        expect(fields.order).toBe(3);
        expect(fields.description).toBe('A description');
        expect(fields.layout).toBe('docs');
        expect(fields.date).toBe('2026-01-15');
    });

    it('should return empty object when no front matter', () => {
        const content = '# Just a page\n\nNo front matter.';
        expect(service.parseFrontMatterFields(content)).toEqual({});
    });

    it('should return empty object for empty front matter', () => {
        const content = '---\n---\n\n# Page';
        expect(service.parseFrontMatterFields(content)).toEqual({});
    });

    it('should be case-insensitive for field names', () => {
        const content = '---\nPublic: true\nTitle: My Title\n---\n\n# Page';
        const fields = service.parseFrontMatterFields(content);
        expect(fields.public).toBe(true);
        expect(fields.title).toBe('My Title');
    });

    it('should handle boolean values case-insensitively', () => {
        const content = '---\npublic: TRUE\nassets: False\n---\n\n# Page';
        const fields = service.parseFrontMatterFields(content);
        expect(fields.public).toBe(true);
        expect(fields.assets).toBe(false);
    });
});

describe('FrontMatterService - mergeDocuments', () => {
    const service = new FrontMatterService();

    it('should append source body after target body with blank line separator', () => {
        const target = '# Target\n\nTarget content.';
        const source = '# Source\n\nSource content.';
        const result = service.mergeDocuments(target, source);
        expect(result).toBe('# Target\n\nTarget content.\n\n# Source\n\nSource content.');
    });

    it('should keep target front matter when source has none', () => {
        const target = '---\ntitle: Target Title\n---\n\n# Target body';
        const source = '# Source body';
        const result = service.mergeDocuments(target, source);
        expect(result).toBe('---\ntitle: Target Title\n---\n\n# Target body\n\n# Source body');
    });

    it('should adopt source front matter when target has none', () => {
        const target = '# Target body';
        const source = '---\ntitle: Source Title\n---\n\n# Source body';
        const result = service.mergeDocuments(target, source);
        expect(result).toBe('---\ntitle: Source Title\n---\n\n# Target body\n\n# Source body');
    });

    it('should give target priority for overlapping properties', () => {
        const target = '---\ntitle: Target Title\npublic: true\n---\n\nTarget body';
        const source = '---\ntitle: Source Title\npublic: false\n---\n\nSource body';
        const result = service.mergeDocuments(target, source);
        expect(result).toContain('title: Target Title');
        expect(result).toContain('public: true');
        expect(result).not.toContain('Source Title');
        expect(result).not.toContain('public: false');
    });

    it('should copy source-only properties to target', () => {
        const target = '---\ntitle: Target Title\n---\n\nTarget body';
        const source = '---\ndraft: true\norder: 5\n---\n\nSource body';
        const result = service.mergeDocuments(target, source);
        expect(result).toContain('title: Target Title');
        expect(result).toContain('draft: true');
        expect(result).toContain('order: 5');
    });

    it('should merge and dedupe aliases from both documents', () => {
        const target = '---\naliases:\n  - Alpha\n  - Beta\n---\n\nTarget body';
        const source = '---\naliases:\n  - Beta\n  - Gamma\n---\n\nSource body';
        const result = service.mergeDocuments(target, source);
        // Should contain all three, Beta only once
        const merged = service.parseAliases(result);
        expect(merged).toEqual(['Alpha', 'Beta', 'Gamma']);
    });

    it('should add source aliases when target has none', () => {
        const target = '---\ntitle: Target\n---\n\nTarget body';
        const source = '---\naliases:\n  - Alias A\n---\n\nSource body';
        const result = service.mergeDocuments(target, source);
        const merged = service.parseAliases(result);
        expect(merged).toEqual(['Alias A']);
    });

    it('should keep target aliases when source has none', () => {
        const target = '---\naliases:\n  - Alias A\n---\n\nTarget body';
        const source = '---\ntitle: Source\n---\n\nSource body';
        const result = service.mergeDocuments(target, source);
        const merged = service.parseAliases(result);
        expect(merged).toEqual(['Alias A']);
    });

    it('should preserve unknown/custom properties from source', () => {
        const target = '---\ntitle: Target\n---\n\nTarget body';
        const source = '---\ncustom_field: hello\nanother: world\n---\n\nSource body';
        const result = service.mergeDocuments(target, source);
        expect(result).toContain('custom_field: hello');
        expect(result).toContain('another: world');
    });

    it('should preserve unknown/custom properties from target', () => {
        const target = '---\ncustom_field: original\ntitle: Target\n---\n\nTarget body';
        const source = '---\ncustom_field: replaced\n---\n\nSource body';
        const result = service.mergeDocuments(target, source);
        expect(result).toContain('custom_field: original');
        expect(result).not.toContain('custom_field: replaced');
    });

    it('should handle both documents with no front matter', () => {
        const target = '# Target';
        const source = '# Source';
        const result = service.mergeDocuments(target, source);
        expect(result).toBe('# Target\n\n# Source');
    });

    it('should handle empty source body', () => {
        const target = '---\ntitle: Target\n---\n\n# Target body';
        const source = '---\ndraft: true\n---\n';
        const result = service.mergeDocuments(target, source);
        expect(result).toContain('title: Target');
        expect(result).toContain('draft: true');
    });

    it('should handle empty target body', () => {
        const target = '---\ntitle: Target\n---\n';
        const source = '# Source body\n\nSome content.';
        const result = service.mergeDocuments(target, source);
        expect(result).toContain('title: Target');
        expect(result).toContain('# Source body');
    });

    it('should merge inline array aliases with list aliases', () => {
        const target = '---\naliases: [Alpha, Beta]\n---\n\nTarget body';
        const source = '---\naliases:\n  - Gamma\n  - Alpha\n---\n\nSource body';
        const result = service.mergeDocuments(target, source);
        const merged = service.parseAliases(result);
        expect(merged).toEqual(['Alpha', 'Beta', 'Gamma']);
    });

    it('should preserve source multi-line custom properties', () => {
        const target = '---\ntitle: Target\n---\n\nTarget body';
        const source = '---\ntags:\n  - tag1\n  - tag2\n---\n\nSource body';
        const result = service.mergeDocuments(target, source);
        expect(result).toContain('tags:');
        expect(result).toContain('  - tag1');
        expect(result).toContain('  - tag2');
    });

    it('should not duplicate the blank line separator when target body ends with newline', () => {
        const target = '---\ntitle: Target\n---\n\nTarget body\n';
        const source = 'Source body';
        const result = service.mergeDocuments(target, source);
        // Should not have triple newlines
        expect(result).not.toMatch(/\n\n\n/);
    });
});

describe('FrontMatterService: values as YAML writes them', () => {
    const service = new FrontMatterService();
    const fields = (...lines: string[]) => service.parseFrontMatterFields(['---', ...lines, '---', 'Body'].join('\n'));

    it('reads true and false in quotes, with a comment after them, and as yes, no, on and off', () => {
        for (const value of ['false # keep private', '"false"', "'false'", 'off', 'Off', 'NO', 'n', '"no"  # later', 'False\t# tab before the comment']) {
            expect(fields(`public: ${value}`).public, value).toBe(false);
        }
        for (const value of ['true  # not ready', '"true"', "'True'", 'on', 'ON', 'y', 'Yes # for now']) {
            expect(fields(`draft: ${value}`).draft, value).toBe(true);
        }
    });

    it('reads a key in quotes, and keys in front matter that is indented as a whole', () => {
        expect(fields('"public": false').public).toBe(false);
        expect(fields(' public: false', ' title: Indented').public).toBe(false);
        expect(fields(' public: false', ' title: Indented').title).toBe('Indented');
    });

    it('leaves a flag undefined when its value is not a boolean, and says so', () => {
        const page = '---\npublic: maybe\n---\nBody';
        expect(service.parseFrontMatterFields(page).public).toBeUndefined();
        expect(service.findUnreadableFlags(page)).toEqual(['"public: maybe" on line 2 is not a value that can be read. Write true or false.']);
    });

    it('reports nothing for flags it can read, flags with no value and pages with no flags', () => {
        for (const page of [
            '---\npublic: false # keep private\ndraft: "true"\n---\nBody',
            '---\npublic:\ndraft: # to decide\n---\nBody',
            '---\npublic: ~\ndraft: null\n---\nBody',
            '---\ntitle: Sample\n---\nBody',
            'No front matter\n\npublic: maybe\n',
            '---\n\nA paragraph between two rules.\n\n---\nBody',
            '',
        ]) {
            expect(service.findUnreadableFlags(page), page).toEqual([]);
        }
    });

    it('reports a flag that is not read because of where it is written', () => {
        // Indented under, or out of line with, the keys around it
        expect(service.findUnreadableFlags('---\ntitle: Sample\n public: false\n---\nBody')).toHaveLength(1);
        expect(service.findUnreadableFlags('---\nsharing:\n  public: false\n---\nBody')).toHaveLength(1);
        // Front matter that never closes, or closes on an indented line
        expect(service.findUnreadableFlags('---\npublic: false\n\nBody')[0]).toContain('no "---" line closes');
        expect(service.findUnreadableFlags('---\npublic: false\n ---\nBody')[0]).toContain('no "---" line closes');
        // A line that is not YAML, so the block is not front matter
        expect(service.findUnreadableFlags('---\npublic: false\nsome stray words\n---\nBody')[0]).toContain('line 3 ("some stray words")');
        // Front matter under a blank first line
        expect(service.findUnreadableFlags('\n---\ndraft: true\n---\nBody')[0]).toContain('does not start on the first line');
        // Both values
        expect(service.findUnreadableFlags('---\npublic: true\npublic: false\n---\nBody')[0]).toContain('both true and false');
    });

    it('checks only the flags it is asked about', () => {
        const page = '---\nretina: sometimes\npublic: maybe\n---\nBody';
        expect(service.findUnreadableFlags(page, ['retina'])).toEqual(['"retina: sometimes" on line 2 is not a value that can be read. Write true or false.']);
    });

    it('strips quotes from a string only when they are a pair', () => {
        expect(fields('title: Why I stopped saying "no"').title).toBe('Why I stopped saying "no"');
        expect(fields("title: 'Tis the season").title).toBe("'Tis the season");
        expect(fields('title: "Closed" and "open').title).toBe('"Closed" and "open');
        expect(fields('title: "A pair"').title).toBe('A pair');
        expect(fields('title: "A pair" # with a comment').title).toBe('A pair');
        expect(fields("title: 'It''s here'").title).toBe("It's here");
        expect(fields('title: "Say \\"hello\\""').title).toBe('Say "hello"');
        // A plain value keeps what looks like a comment: "Issue #5" is a title
        expect(fields('title: Issue #5 fixed').title).toBe('Issue #5 fixed');
    });

    it('reads an order with a comment or quotes, and none from an empty value', () => {
        expect(fields('order: 2 # second').order).toBe(2);
        expect(fields('order: "3"').order).toBe(3);
        expect(fields('order:').order).toBeUndefined();
    });

    it('closes front matter on a "---" at the start of a line only', () => {
        const page = '---\ndescription: |\n  first\n  ---\n  second\npublic: false\n---\nBody';
        expect(service.parseFrontMatterFields(page).public).toBe(false);
        expect(service.stripFrontMatter(page)).toBe('Body');
        expect(service.extractFrontMatter(page)).toBe('description: |\n  first\n  ---\n  second\npublic: false');
    });

    it('keeps the text between two rules at the top of a page that has no front matter', () => {
        const page = '---\n\nAn opening paragraph.\n\n---\n\nThe rest.';
        expect(service.stripFrontMatter(page)).toBe(page);
        expect(service.extractFrontMatter(page)).toBeNull();
        expect(service.parseFrontMatterFields(page)).toEqual({});
    });
});

describe('FrontMatterService: aliases as YAML writes them', () => {
    const service = new FrontMatterService();

    it('reads a list that is not indented', () => {
        const page = '---\naliases:\n- One\n- Two\ntitle: Sample\n---\nBody';
        expect(service.parseAliases(page)).toEqual(['One', 'Two']);
        expect(service.updateAlias(page, 'Two', 'Three')).toBe('---\naliases:\n- One\n- Three\ntitle: Sample\n---\nBody');
    });

    it('reads the key in any case, and keeps its case when writing', () => {
        expect(service.parseAliases('---\nAliases: [One]\n---\n')).toEqual(['One']);
        expect(service.updateAlias('---\nAliases: [One]\n---\n', 'One', 'Two')).toBe('---\nAliases: [Two]\n---\n');
        expect(service.updateAlias('---\nAliases: [One, Two]\n---\n', 'One', 'A, B')).toBe('---\nAliases:\n  - A, B\n  - Two\n---\n');
    });

    it('writes an alias so that it reads back, in quotes where a plain value would not', () => {
        const list = '---\naliases:\n  - Old\n  - Other\n---\n';
        const single = '---\naliases: Old\n---\n';
        const inline = '---\naliases: [Old, Other]\n---\n';
        for (const alias of ["'90s Music", 'The "Plan"', '[Draft] Plan', '"Quoted"', 'Note: one', '# Heading', 'C#', "It's", '- dash', 'back\\slash']) {
            expect(service.parseAliases(service.updateAlias(list, 'Old', alias)!), alias).toEqual([alias, 'Other']);
            expect(service.parseAliases(service.updateAlias(single, 'Old', alias)!), alias).toEqual([alias]);
            expect(service.parseAliases(service.updateAlias(inline, 'Old', alias)!), alias).toEqual([alias, 'Other']);
        }
        expect(service.updateAlias(single, 'Old', '[Draft] Plan')).toBe("---\naliases: '[Draft] Plan'\n---\n");
        expect(service.updateAlias(list, 'Old', "'90s Music")).toBe("---\naliases:\n  - '''90s Music'\n  - Other\n---\n");
        // A value that needs no quotes gets none
        expect(service.updateAlias(list, 'Old', 'The "Plan"')).toBe('---\naliases:\n  - The "Plan"\n  - Other\n---\n');
    });

    it('keeps the quotes an alias has, and escapes the new alias for them', () => {
        expect(service.updateAlias('---\naliases:\n  - "Old"\n---\n', 'Old', 'Say "hi"')).toBe('---\naliases:\n  - "Say \\"hi\\""\n---\n');
        expect(service.updateAlias("---\naliases: ['Old', B]\n---\n", 'Old', "It's")).toBe("---\naliases: ['It''s', B]\n---\n");
        expect(service.parseAliases("---\naliases: ['It''s', \"a, b\", C] # three\n---\n")).toEqual(["It's", 'a, b', 'C']);
    });
});

describe('FrontMatterService: merging lists that are not indented', () => {
    const service = new FrontMatterService();

    it('keeps the items of a source list written without indentation', () => {
        const merged = service.mergeDocuments('---\ntitle: Target\n---\nTarget body', '---\ntags:\n- one\n- two\nstatus: open\n---\nSource body');
        expect(merged).toBe('---\ntitle: Target\ntags:\n- one\n- two\nstatus: open\n---\n\nTarget body\n\nSource body');
    });

    it('merges aliases written without indentation, on either side', () => {
        const merged = service.mergeDocuments('---\naliases:\n- One\ntitle: Target\n---\nA', '---\nAliases:\n- Two\n- "Quoted"\n---\nB');
        expect(service.parseAliases(merged)).toEqual(['One', 'Two', 'Quoted']);
        expect(merged).toContain('title: Target');
    });

    it('keeps a body that holds an indented "---" under a list', () => {
        const merged = service.mergeDocuments('---\ntitle: Target\n---\n- item\n\n  ---\n\n  more', 'Source body');
        expect(merged).toBe('---\ntitle: Target\n---\n\n- item\n\n  ---\n\n  more\n\nSource body');
    });
});
