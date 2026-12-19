import { describe, expect, it } from 'vitest'
import * as LSP from 'vscode-languageserver/node'
import { TextDocument } from 'vscode-languageserver-textdocument'

import Analyzer from '../analyser'
import { initializeParser } from '../parser'

async function symbolsFor(source: string, includeLocalVariables?: boolean) {
  const uri = 'file:///document-symbols.sh'
  const analyzer = new Analyzer({
    parser: await initializeParser(),
    workspaceFolder: null,
  })
  analyzer.analyze({
    uri,
    document: TextDocument.create(uri, 'shellscript', 1, source),
  })
  return analyzer.getDeclarationsForUri({ uri, includeLocalVariables })
}

describe('document symbols', () => {
  it.each(['else', 'elif test "$other"; then'])(
    'keeps the possible global in %s when the function body is an if',
    async (branch) => {
      const source = [
        'build() if test "$flag"; then',
        '  local result=private',
        '  result=updated',
        branch,
        '  result=public',
        'fi',
      ].join('\n')

      expect(await symbolsFor(source, false)).toMatchObject([
        { name: 'build' },
        { name: 'result', location: { range: { start: { line: 4, character: 2 } } } },
      ])
    },
  )

  it('keeps condition and branch locals hidden in an unbraced function', async () => {
    const source = [
      'build() if local shared; test "$flag"; then',
      '  local result=one',
      '  result=updated',
      'else',
      '  local result=two',
      '  result=changed',
      '  shared=updated',
      'fi',
    ].join('\n')
    expect(await symbolsFor(source, false)).toMatchObject([{ name: 'build' }])
  })

  it.each(['else', 'elif test "$other"; then'])(
    'carries earlier elif conditions into %s without carrying their then arms',
    async (branch) => {
      const source = [
        'build() if test "$flag"; then',
        '  local result=first',
        'elif local result=condition; test "$more"; then',
        '  local other=private',
        branch,
        '  result=updated',
        '  other=public',
        'fi',
      ].join('\n')
      expect(await symbolsFor(source, false)).toMatchObject([
        { name: 'build' },
        { name: 'other', location: { range: { start: { line: 6, character: 2 } } } },
      ])
    },
  )

  it('hides only known locals, including subsequent writes', async () => {
    const symbols = await symbolsFor(
      [
        'build() {',
        '  before=global; local before=local',
        '  local -a items; items[0]=one',
        '  local -A dict; dict[key]=two',
        '  local a=1 b=2; export a=3; readonly b=4',
        '  local value=1; declare -g value=2',
        '  if test "$1"; then local maybe=1; fi; maybe=2',
        '} > /dev/null',
      ].join('\n'),
      false,
    )
    expect(symbols.map((symbol) => symbol.name)).toEqual([
      'build',
      'before',
      'value',
      'maybe',
    ])
  })

  it('lists a reassigned variable only once within its function', async () => {
    const symbols = await symbolsFor(
      [
        'add_log_entry() {',
        '  local log_level=info',
        '  if test "$1"; then',
        '    log_level=warning',
        '  else',
        '    log_level=error',
        '  fi',
        '}',
      ].join('\n'),
    )
    expect(symbols.map(({ name, containerName }) => ({ name, containerName }))).toEqual([
      { name: 'add_log_entry', containerName: undefined },
      { name: 'log_level', containerName: 'add_log_entry' },
    ])
    expect(symbols[1].location.range.start.line).toBe(1)
  })

  it('keeps same-named variables from different functions and the global scope', async () => {
    const symbols = await symbolsFor(
      [
        'value=global',
        'value=changed',
        'first() { local value=first; value=changed; }',
        'second() { local value=second; value=changed; }',
      ].join('\n'),
    )
    expect(
      symbols
        .filter((symbol) => symbol.kind === LSP.SymbolKind.Variable)
        .map((symbol) => symbol.containerName),
    ).toEqual([undefined, 'first', 'second'])
  })

  it('keeps separate definitions of the same function and their variables', async () => {
    const symbols = await symbolsFor('f() { local value=1; }\nf() { local value=2; }')
    expect(symbols.map((symbol) => symbol.name)).toEqual(['f', 'value', 'f', 'value'])
  })
})
