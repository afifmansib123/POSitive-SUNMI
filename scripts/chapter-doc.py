#!/usr/bin/env python3
"""Build a chapter document from a template, so the code it shows is the code that is committed.

  scripts/chapter-doc.py <template.md> docs/chapters/chapter-NN-<name>.md

In the template, on a line of its own inside a code fence:
  {{file:apps/pos/src/held.ts}}                      the whole file
  {{between:path|text on the first line|text on the line after the last}}
                                                     from the first line that contains the first
                                                     text up to (not including) the next line that
                                                     contains the second
  {{between:path|text on the first line|}}          with nothing after the second bar: up to the
                                                     end of the file
Paths are from the repository's root. It fails, and writes nothing, if a marker is not found.
The template is a working file: keep it outside the repository (for example ~/.positive-dev/).
"""
import os, re, sys

root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
src = open(sys.argv[1]).read()

def whole(m):
    return open(os.path.join(root, m.group(1))).read().rstrip('\n')

def between(m):
    path, start, end = m.group(1).split('|')
    lines = open(os.path.join(root, path)).read().split('\n')
    i = next(k for k, l in enumerate(lines) if start in l)
    j = next(k for k, l in enumerate(lines) if end in l and k > i) if end else len(lines)
    return '\n'.join(lines[i:j]).rstrip('\n')

src = re.sub(r'\{\{file:([^}]+)\}\}', whole, src)
src = re.sub(r'\{\{between:([^}]+)\}\}', between, src)
assert '{{' not in src, 'a marker was left over'
open(sys.argv[2], 'w').write(src)
print(len(src.split('\n')), 'lines ->', sys.argv[2])
