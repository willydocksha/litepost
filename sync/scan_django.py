#!/usr/bin/env python3
# reads the routes of a django project: methods, query params, body fields and excel columns
# the code is only parsed, never run. usage: scan_django.py <source root> <root urls module>
import ast
import json
import os
import sys

HTTP = ['get', 'post', 'put', 'patch', 'delete']

def s(n): return n.value if isinstance(n, ast.Constant) and isinstance(n.value, str) else None

class Repo:
    def __init__(self, root):
        self.root = root; self.mods = {}
    def mod(self, name):
        # parse a module of the project and index its imports, classes and functions
        if name in self.mods: return self.mods[name]
        p = os.path.join(self.root, name.replace('.', '/'))
        p = p + '.py' if os.path.exists(p + '.py') else os.path.join(p, '__init__.py')
        if not name or not os.path.exists(p): self.mods[name] = None; return None
        t = ast.parse(open(p, encoding='utf8').read())
        m = {'name': name, 'tree': t, 'imp': {}, 'cls': {}, 'fn': {}}
        pkg = name if p.endswith('__init__.py') else name.rsplit('.', 1)[0]
        for n in ast.walk(t):
            if isinstance(n, ast.ImportFrom):
                base = n.module or ''
                if n.level:
                    up = pkg.split('.')[:len(pkg.split('.')) - n.level + 1]
                    base = '.'.join(up + ([n.module] if n.module else []))
                for a in n.names: m['imp'][a.asname or a.name] = (base, a.name)
            elif isinstance(n, ast.Import):
                for a in n.names:
                    if a.asname: m['imp'][a.asname] = (a.name, None)
        for n in t.body:
            if isinstance(n, ast.ClassDef): m['cls'][n.name] = n
            if isinstance(n, ast.FunctionDef): m['fn'][n.name] = n
        self.mods[name] = m; return m
    def resolve(self, m, node):
        # expression -> (module, name) of a class or function
        if isinstance(node, ast.Name):
            if node.id in m['cls'] or node.id in m['fn']: return m, node.id
            if node.id in m['imp']:
                b, a = m['imp'][node.id]
                mm = self.mod(b)
                if mm and a: 
                    if a in mm['cls'] or a in mm['fn']: return mm, a
        if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.value.id in m['imp']:
            b, a = m['imp'][node.value.id]
            mm = self.mod(b + '.' + a if a else b)
            if mm and (node.attr in mm['cls'] or node.attr in mm['fn']): return mm, node.attr
        return None
    def method(self, m, cname, meth):
        # find a method through the base classes
        c = m['cls'].get(cname)
        if not c: return None
        for n in c.body:
            if isinstance(n, ast.FunctionDef) and n.name == meth: return m, cname, n
        for b in c.bases:
            r = self.resolve(m, b)
            if r and r[1] in r[0]['cls']:
                x = self.method(r[0], r[1], meth)
                if x: return x
        return None

def add(tree, path):
    for p in path: tree = tree.setdefault(p, {})
    return tree

def scan(repo, m, cname, fn, out, env=None, seen=None, own=None, depth=0):
    # collect GET params, FILES, POST fields and json body shape from a function and what it calls
    seen = seen if seen is not None else set()
    own = own or (m, cname)
    key = (m['name'], cname, fn.name, json.dumps(env or {}, sort_keys=True))
    if key in seen or depth > 5: return
    seen.add(key)
    env = dict(env or {})
    def path(n):
        # body path of an expression or None
        if isinstance(n, ast.Name): return env.get(n.id)
        if isinstance(n, ast.BoolOp): return next((p for p in map(path, n.values) if p is not None), None)
        if isinstance(n, ast.Call):
            f = n.func
            if isinstance(f, ast.Attribute):
                if f.attr == 'loads' and n.args and 'request.body' in ast.unparse(n.args[0]): return []
                if f.attr == 'get' and n.args and s(n.args[0]):
                    b = path(f.value)
                    if b is not None: return b + [s(n.args[0])]
            if isinstance(f, ast.Name) and f.id in ('list', 'enumerate', 'reversed', 'sorted') and n.args: return path(n.args[0])
        if isinstance(n, ast.Subscript):
            b = path(n.value)
            if b is not None:
                if s(n.slice): return b + [s(n.slice)]
                if isinstance(n.slice, ast.Constant): return b + ['[]']
        return None
    def bind(t, it):
        p = path(it)
        if p is None: return
        if isinstance(it, ast.Call) and isinstance(it.func, ast.Name) and it.func.id == 'enumerate' and isinstance(t, ast.Tuple): t = t.elts[-1]
        if isinstance(t, ast.Name): env[t.id] = p + ['[]']
    nodes = list(ast.walk(fn))
    # two passes so names bound later in walk order are known
    for _ in range(3):
        for n in nodes:
            if isinstance(n, (ast.For, ast.comprehension)): bind(n.target, n.iter)
            if isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.targets[0], ast.Name):
                p = path(n.value)
                if p is not None: env[n.targets[0].id] = p
            # index, value = helpers.search_data_of_array_json(body.get('data'), {...})
            if isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Tuple) and isinstance(n.value, ast.Call) and 'search_data_of_array_json' in ast.unparse(n.value.func) and n.value.args:
                p = path(n.value.args[0]); last = n.targets[0].elts[-1]
                if p is not None and isinstance(last, ast.Name) and last.id != '_': env[last.id] = p + ['[]']
    for n in nodes:
        if isinstance(n, ast.Assign) and any('valid_header' in ast.unparse(t) or 'required_header' in ast.unparse(t) for t in n.targets) and isinstance(n.value, (ast.List, ast.Tuple)):
            for e in n.value.elts:
                if s(e) and s(e) not in out['excel']: out['excel'].append(s(e))
        if isinstance(n, (ast.Call, ast.Subscript)):
            p = path(n)
            if p: add(out['body'], p)
            base = n.func.value if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr in ('get', 'getlist') else n.value if isinstance(n, ast.Subscript) else None
            k = s(n.args[0]) if isinstance(n, ast.Call) and n.args else s(n.slice) if isinstance(n, ast.Subscript) else None
            if base is not None and k:
                b = ast.unparse(base)
                for a, o in (('request.GET', 'params'), ('request.FILES', 'files'), ('request.POST', 'form')):
                    if b.endswith(a) and k not in out[o]: out[o].append(k)
        if isinstance(n, ast.Call):
            tgt = None; f = n.func
            if isinstance(f, ast.Attribute):
                v = f.value
                if isinstance(v, ast.Name) and v.id in ('self', 'cls'):
                    a = f.attr
                    tgt = repo.method(own[0], own[1], a) or repo.method(m, cname, a) if cname else None
                    nown = own
                elif isinstance(v, ast.Call) and isinstance(v.func, ast.Name) and v.func.id == 'super' and cname:
                    for b in m['cls'][cname].bases:
                        r = repo.resolve(m, b)
                        if r and r[1] in r[0]['cls']: tgt = tgt or repo.method(r[0], r[1], f.attr)
                    nown = own
                elif isinstance(v, ast.Call):
                    r = repo.resolve(m, v.func)
                    if r and r[1] in r[0]['cls']: tgt = repo.method(r[0], r[1], f.attr); nown = r
            if tgt is None:
                r = repo.resolve(m, f)
                if r and r[1] in r[0]['fn']: tgt = (r[0], None, r[0]['fn'][r[1]]); nown = (r[0], None)
            if tgt:
                mm, cc, ff = tgt
                names = [a.arg for a in ff.args.args]
                if names and names[0] in ('self', 'cls'): names = names[1:]
                e2 = {}
                req = False
                for nm, a in list(zip(names, n.args)) + [(k.arg, k.value) for k in n.keywords]:
                    p = path(a)
                    if p is not None and nm: e2[nm] = p
                    if 'request' in ast.unparse(a): req = True
                if e2 or req: scan(repo, mm, cc, ff, out, e2, seen, nown if nown[1] else None, depth + 1)

def routes(repo, mod, prefix, out):
    m = repo.mod(mod)
    for n in ast.walk(m['tree']):
        if not (isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in ('path', 're_path') and len(n.args) >= 2): continue
        u = s(n.args[0]); v = n.args[1]
        if u is None: continue
        if isinstance(v, ast.Call) and isinstance(v.func, ast.Name) and v.func.id == 'include':
            if v.args and s(v.args[0]): routes(repo, s(v.args[0]), prefix + u, out)
            continue
        if isinstance(v, ast.Call) and isinstance(v.func, ast.Attribute) and v.func.attr == 'as_view':
            r = repo.resolve(m, v.func.value)
            if not r: print('unresolved', mod, u, file=sys.stderr); continue
            ms = {}
            for h in HTTP:
                x = repo.method(r[0], r[1], h)
                if not x: continue
                o = {'params': [], 'files': [], 'form': [], 'body': {}, 'excel': []}
                scan(repo, x[0], x[1], x[2], o, own=r)
                ms[h.upper()] = o
            out[prefix + u] = {'view': r[0]['name'] + '.' + r[1], 'methods': ms}
        else: print('skip', mod, u, ast.unparse(v)[:60], file=sys.stderr)


if __name__ == '__main__':
    out = {}
    routes(Repo(sys.argv[1]), sys.argv[2], '', out)
    json.dump(out, sys.stdout)
