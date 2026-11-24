/**
 * Replace each `{{token}}` of a template by its value, in one pass: a value is inserted as it is,
 * so a page about templates may show `{{toc}}` and a page about shells may show `$&`. A token
 * without a value stays.
 */
export function fillTemplate(template: string, values: Record<string, string>): string {
    return template.replace(/\{\{([a-z-]+)\}\}/g, (token, name: string) => (Object.hasOwn(values, name) ? values[name]! : token));
}
