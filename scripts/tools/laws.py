#!/usr/bin/env python3
"""Look up the Swedish law sections that the lessons cite.

  laws.py fetch                 download the current consolidated texts
  laws.py show tf 3:17 [...]    print one or more sections
  laws.py lesson <lesson-id>    print a lesson followed by every section it cites
  laws.py cites                 check that every cited section exists
  laws.py quotes                check that every quoted Swedish law text matches the current law

Texts are cached in .cache/laws (not committed). Run fetch first.
"""
import os, re, subprocess, sys, glob
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
CACHE = os.path.join(ROOT, '.cache', 'laws')
LAWS = {'tf': '1998:1276', 'vmf': '2007:90', 'kkl': '1998:488', 'kkf': '1998:980',
        'tbl': '1951:649', 'vtdl': '2001:559', 'vtdf': '2001:651',
        'tsl': '1975:1410', 'fof': '2009:211', 'fsl': '2006:227', 'vtrf': '2019:383'}

def fetch():
    """The Riksdag's open data copy of the consolidated texts (source: Regeringskansliet / Lagrummet)."""
    os.makedirs(CACHE, exist_ok=True)
    for k, sfs in LAWS.items():
        url = f"https://data.riksdagen.se/dokument/sfs-{sfs.replace(':', '-')}.text"
        t = subprocess.run(['curl', '-sSL', '--fail', '--max-time', '60', '--retry', '3', url],
                           capture_output=True, check=True).stdout.decode('utf-8', 'replace').replace('\r', '')
        with open(os.path.join(CACHE, k + '.txt'), 'w') as f:
            f.write(t)
        amended = re.search(r'Ändrad:\s*(.+)', t)
        print(k, sfs, len(t), amended.group(1).strip() if amended else '')

def sections(k):
    """{'3:17': [text, ...]} – a list, because a future version of a section can be printed too."""
    out, chap, cur, prev = {}, None, None, ''
    chaptered = k not in ('tbl', 'vtdl', 'vtdf', 'tsl')
    for line in open(os.path.join(CACHE, k + '.txt')):
        s = line.rstrip('\n')
        m = re.match(r'^(\d+)(?: ?([a-z]))? kap\. +[A-ZÅÄÖ]', s)
        if m and chaptered and not re.search(r'§', s[:14]):
            n = int(m.group(1))
            if chap is None or n in (chap, chap + 1):
                chap, cur = n, None
                continue
        m = re.match(r'^(\d+)(?: ([a-z]))? §(?: +(?=[A-ZÅÄÖ/0-9])|\s*$)', s)
        if m and not prev.strip():
            key = m.group(1) + (m.group(2) or '')
            cur = f'{chap}:{key}' if chaptered else key
            out.setdefault(cur, []).append('')
        if cur:
            out[cur][-1] += s + '\n'
        prev = s
    return out

def show(k, loc, secs={}):
    if k not in secs:
        secs[k] = sections(k)
    loc = loc.split()[0]
    got = secs[k].get(loc)
    return '\n   --- other version ---\n'.join(re.sub(r'\n{2,}', '\n', x.strip()) for x in got) if got else None

def cites(text):
    seen = []
    for k, loc in re.findall(r'(?:\[\[src:|["\s])(%s)\|([^\]",]+)' % '|'.join(LAWS), text):
        if (k, loc) not in seen:
            seen.append((k, loc))
    return seen

def quotes():
    norm = lambda x: re.sub(r'[^0-9a-zåäöé]+', '', re.sub(r'-\s*\n\s*', '', re.sub(r'[*_]|\[\[[a-z]+:[^\]|]*\|?|\]\]', '', x)).lower())
    bad = n = 0
    for f in sorted(glob.glob(os.path.join(ROOT, 'content/lessons/*/*.md'))):
        for k, loc, body in re.findall(r'^::: law (\w+) (\S+)[^\n]*\n((?:>.*\n)+)', open(f).read(), re.M):
            if k not in LAWS:
                print('  (not a statute, check by hand)', os.path.basename(f), k, loc)
                continue
            n += 1
            law = norm(show(k, loc) or '')
            quote = re.sub(r'^> ?', '', body, flags=re.M)
            for part in re.split(r'…|\.\.\.|\n\s*\n|\[[^\]]*\]', quote):
                if norm(part) and norm(part) not in law:
                    bad += 1
                    print(os.path.basename(f), k, loc, 'DIFFERS:', part.strip()[:300])
    print(n, 'quotes checked,', bad, 'differences')
    return bad > 0

def main(a):
    if not a or a[0] in ('-h', '--help'):
        print(__doc__)
    elif a[0] == 'fetch':
        fetch()
    elif a[0] == 'show':
        for loc in a[2:]:
            print(f'[{a[1]} {loc}]', show(a[1], loc) or 'NOT FOUND', '\n')
    elif a[0] == 'lesson':
        f = glob.glob(os.path.join(ROOT, 'content/lessons/*', a[1] + '.md'))[0]
        text = open(f).read()
        print(text, '\n' + '=' * 70)
        for k, loc in cites(text):
            print(f'[{k} {loc}]', show(k, loc) or 'NOT FOUND', '\n')
    elif a[0] == 'quotes':
        return quotes()
    elif a[0] == 'cites':
        bad = n = 0
        for f in glob.glob(os.path.join(ROOT, 'content/**/*.*'), recursive=True):
            if not f.endswith(('.md', '.yaml')):
                continue
            for k, loc in cites(open(f).read()):
                n += 1
                if not show(k, loc):
                    bad += 1
                    print(os.path.relpath(f, ROOT), k, loc, 'NOT FOUND')
        print(n, 'citations checked,', bad, 'missing')
        return bad > 0

if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
