/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Escapes a value for embedding inside a PowerShell single-quoted string literal.
 * PowerShell also treats the curly quotes U+2018..U+201B as single-quote delimiters.
 */
export function escapePsSingleQuoted(value: unknown): string {
  return `${value ?? ''}`.replace(/['\u2018\u2019\u201A\u201B]/g, (q) => q + q);
}

/** Escapes a value for embedding inside a regular (non-verbatim) C# string literal. */
export function escapeCSharpString(value: unknown): string {
  return `${value ?? ''}`
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
}

/** Escapes a value for embedding as XML element text or attribute value. */
export function escapeXml(value: unknown): string {
  return `${value ?? ''}`
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Prevents text embedded in a PowerShell '<# ... #>' block comment from closing the comment early. */
export function escapePsBlockComment(value: unknown): string {
  return `${value ?? ''}`.replace(/#>/g, '# >');
}

/** Collapses a value to a single line so it stays inside a PowerShell '#' line comment. */
export function toPsLineComment(value: unknown): string {
  return `${value ?? ''}`.replace(/[\r\n]+/g, ' ');
}
