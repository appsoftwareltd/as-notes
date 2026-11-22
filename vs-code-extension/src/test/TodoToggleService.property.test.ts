import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { toggleTodoLine } from '../TodoToggleService.js';

/**
 * The todo toggle cycles a line through todo → done → plain text. Whatever the line, the
 * indentation is kept, and three toggles bring plain text back to what it was.
 *
 * Fixed seed and run count. `TODO_FUZZ_RUNS` and `TODO_FUZZ_SEED` change them.
 */
function fuzz(runs: number): fc.Parameters<unknown> {
    const seed = process.env.TODO_FUZZ_SEED;
    return { numRuns: Number(process.env.TODO_FUZZ_RUNS ?? runs), seed: seed === undefined ? 20261122 : Number(seed) };
}

const indent = fc.string({ maxLength: 6, unit: fc.constantFrom(' ', '\t') });
const words = fc.string({ maxLength: 30, unit: fc.constantFrom('a', 'B', ' ', '#', '[', ']', 'x', '-', '*', '1', '.') });

describe('toggleTodoLine', () => {
    it('keeps the indentation of any line', () => {
        fc.assert(
            fc.property(indent, words, (pad, text) => {
                const toggled = toggleTodoLine(pad + text);
                expect(toggled.startsWith(pad)).toBe(true);
            }),
            fuzz(3000),
        );
    });

    it('brings plain text back after three toggles: todo, done, plain', () => {
        fc.assert(
            fc.property(indent, words.filter((t) => !/^\s/.test(t) && !/^[-*]\s/.test(t) && t.trim().length > 0), (pad, text) => {
                const line = pad + text;
                const todo = toggleTodoLine(line);
                const done = toggleTodoLine(todo);
                expect(todo).toBe(`${pad}- [ ] ${text}`);
                expect(done).toBe(`${pad}- [x] ${text}`);
                expect(toggleTodoLine(done)).toBe(line);
            }),
            fuzz(3000),
        );
    });

    it('turns a list item into a todo with the same bullet and text', () => {
        fc.assert(
            fc.property(indent, fc.constantFrom('-', '*'), words.filter((t) => !/^\s/.test(t) && !/^\[[ xX]\]/.test(t)), (pad, bullet, text) => {
                expect(toggleTodoLine(`${pad}${bullet} ${text}`)).toBe(`${pad}${bullet} [ ] ${text}`);
            }),
            fuzz(2000),
        );
    });
});
