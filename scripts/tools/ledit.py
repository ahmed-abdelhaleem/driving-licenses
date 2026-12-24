"""Small helper for scripted lesson edits: exact replacements, recap points and the "checked" date."""
import glob, os, re
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
CHECKED = '24 December 2026'

def lesson(lid, recap=None, rep=(), summary=None, sources=()):
    f = glob.glob(os.path.join(ROOT, 'content/lessons/*', lid + '.md'))[0]
    t = open(f).read()
    for a, b in rep:
        assert t.count(a) == 1, (lid, t.count(a), a[:80])
        t = t.replace(a, b)
    head, body = t.split('\n---\n', 1)
    if recap:
        head = re.sub(r'\nrecap:\n(  - .*\n)+', '\n', head + '\n').rstrip('\n')
        rows = ''.join('  - "%s"\n' % r.replace('"', '\\"') for r in recap)
        head = head.replace('\nsources: [', '\nrecap:\n' + rows + 'sources: [', 1)
        assert '\nrecap:\n' in head, lid
    if summary:
        head = re.sub(r'\nsummary: .*', lambda m: '\nsummary: ' + summary, head)
    for s in sources:
        if not re.search(r'\nsources: \[[^\]]*\b' + re.escape(s) + r'\b', head):
            head = re.sub(r'(\nsources: \[[^\]]*)\]', lambda m: m.group(1) + ', ' + s + ']', head)
    head = re.sub(r'\nupdated: .*', '', head)
    head = head.replace('\nsources: [', f'\nupdated: {CHECKED}\nsources: [', 1)
    open(f, 'w').write(head + '\n---\n' + body)
