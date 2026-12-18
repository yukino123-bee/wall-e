// Strips stray markdown formatting from assistant replies while preserving fenced and inline code.
export function tidy(text: string): string {
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((part, i) => {
      if (i % 2) return part;
      return part
        .replace(/^([ \t]*)\*[ \t]+/gm, '$1• ')
        .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
        .replace(/(^|[\s(["'“])\*+(?=\S)/g, '$1')
        .replace(/(?<=\S)\*+(?=$|[\s.,;:!?)\]"'”])/gm, '');
    })
    .join('');
}
