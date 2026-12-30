// reads the routes of a go project that uses chi: methods, query params, form fields and body fields
// the code is only parsed, never run. usage: go run scan_go.go <source root> <route package folder>
package main

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"regexp"
	"strconv"
	"strings"
)

type (
	// one parsed package folder
	pkg struct {
		dir     string
		funcs   map[string]*fn
		methods map[string][]*fn
		types   map[string]*typ
	}
	// a function with the imports of its file
	fn struct {
		pkg  *pkg
		imp  map[string]string
		recv string
		decl *ast.FuncDecl
	}
	typ struct {
		pkg  *pkg
		imp  map[string]string
		expr ast.Expr
	}
	tree map[string]any
	// what one endpoint accepts
	info struct {
		Params []string `json:"params"`
		Files  []string `json:"files"`
		Form   []string `json:"form"`
		Body   tree     `json:"body"`
		Json   string   `json:"json"` // form field that carries the body as json
		Excel  []string `json:"excel"`
	}
	route struct {
		View    string           `json:"view"`
		Methods map[string]*info `json:"methods"`
	}
)

var (
	pkgs   = map[string]*pkg{}
	module string
	routes = map[string]*route{}
	verbs  = map[string]string{"Get": "GET", "Post": "POST", "Put": "PUT", "Patch": "PATCH", "Delete": "DELETE"}
)

func fail(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func add(list []string, s string) []string {
	for _, x := range list {
		if x == s {
			return list
		}
	}
	return append(list, s)
}

func text(e ast.Expr) (string, bool) {
	l, ok := e.(*ast.BasicLit)
	if !ok || l.Kind != token.STRING {
		return "", false
	}
	s, err := strconv.Unquote(l.Value)
	return s, err == nil
}

// ---------- load ----------

func load(root string) {
	mod, err := os.ReadFile(filepath.Join(root, "go.mod"))
	fail(err)
	module = regexp.MustCompile(`(?m)^module\s+(\S+)`).FindStringSubmatch(string(mod))[1]
	fail(filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(p, ".go") || strings.HasSuffix(p, "_test.go") {
			return err
		}
		file, err := parser.ParseFile(token.NewFileSet(), p, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(root, filepath.Dir(p))
		dir := filepath.ToSlash(rel)
		k := pkgs[dir]
		if k == nil {
			k = &pkg{dir: dir, funcs: map[string]*fn{}, methods: map[string][]*fn{}, types: map[string]*typ{}}
			pkgs[dir] = k
		}
		// import name -> package folder, only packages of this project
		imp := map[string]string{}
		for _, i := range file.Imports {
			full, _ := strconv.Unquote(i.Path.Value)
			name := path.Base(full)
			if i.Name != nil {
				name = i.Name.Name
			}
			if strings.HasPrefix(full, module+"/") {
				imp[name] = strings.TrimPrefix(full, module+"/")
			}
		}
		for _, d := range file.Decls {
			switch x := d.(type) {
			case *ast.FuncDecl:
				f := &fn{pkg: k, imp: imp, decl: x}
				if x.Recv == nil {
					k.funcs[x.Name.Name] = f
				} else {
					f.recv = baseName(x.Recv.List[0].Type)
					k.methods[x.Name.Name] = append(k.methods[x.Name.Name], f)
				}
			case *ast.GenDecl:
				for _, s := range x.Specs {
					if t, ok := s.(*ast.TypeSpec); ok {
						k.types[t.Name.Name] = &typ{pkg: k, imp: imp, expr: t.Type}
					}
				}
			}
		}
		return nil
	}))
}

func baseName(e ast.Expr) string {
	switch x := e.(type) {
	case *ast.StarExpr:
		return baseName(x.X)
	case *ast.IndexExpr:
		return baseName(x.X)
	case *ast.SelectorExpr:
		return x.Sel.Name
	case *ast.Ident:
		return x.Name
	}
	return ""
}

// package folder and name of a type expression
func where(e ast.Expr, k *pkg, imp map[string]string) (*pkg, string) {
	switch x := e.(type) {
	case *ast.StarExpr:
		return where(x.X, k, imp)
	case *ast.SelectorExpr:
		if id, ok := x.X.(*ast.Ident); ok {
			return pkgs[imp[id.Name]], x.Sel.Name
		}
	case *ast.Ident:
		return k, x.Name
	}
	return nil, ""
}

// the method behind an interface or struct: ProductHandler is implemented by productHandler
func method(k *pkg, owner, name string) *fn {
	if k == nil {
		return nil
	}
	list := k.methods[name]
	for _, f := range list {
		if strings.EqualFold(f.recv, owner) {
			return f
		}
	}
	if len(list) == 1 {
		return list[0]
	}
	return nil
}

// ---------- what a handler accepts ----------

type scope struct {
	f     *fn
	types map[string]ast.Expr // variable -> type
	query map[string]bool     // variables that hold the query values
	req   map[string]bool     // variables that hold the request
	lits  map[string]string   // parameters called with a fixed string
}

func isType(e ast.Expr, name string) bool {
	if s, ok := e.(*ast.StarExpr); ok {
		e = s.X
	}
	x, ok := e.(*ast.SelectorExpr)
	if !ok {
		return false
	}
	id, ok := x.X.(*ast.Ident)
	return ok && id.Name+"."+x.Sel.Name == name
}

func (s *scope) key(e ast.Expr) (string, bool) {
	if v, ok := text(e); ok {
		return v, true
	}
	if id, ok := e.(*ast.Ident); ok {
		v, ok := s.lits[id.Name]
		return v, ok
	}
	return "", false
}

func (s *scope) isReq(e ast.Expr) bool {
	switch x := e.(type) {
	case *ast.StarExpr:
		return s.isReq(x.X)
	case *ast.UnaryExpr:
		return s.isReq(x.X)
	case *ast.Ident:
		return s.req[x.Name]
	}
	return false
}

// r.URL.Query(), GetParams(*r) or a variable that holds one of them
func (s *scope) isQuery(e ast.Expr) bool {
	switch x := e.(type) {
	case *ast.Ident:
		return s.query[x.Name]
	case *ast.CallExpr:
		if sel, ok := x.Fun.(*ast.SelectorExpr); ok && sel.Sel.Name == "Query" && len(x.Args) == 0 {
			u, ok := sel.X.(*ast.SelectorExpr)
			return ok && u.Sel.Name == "URL"
		}
		if t := s.callee(x); t != nil && t.decl.Type.Results != nil && len(t.decl.Type.Results.List) > 0 {
			return isType(t.decl.Type.Results.List[0].Type, "url.Values")
		}
	}
	return false
}

// the project function a call goes to
func (s *scope) callee(c *ast.CallExpr) *fn {
	switch x := c.Fun.(type) {
	case *ast.Ident:
		return s.f.pkg.funcs[x.Name]
	case *ast.SelectorExpr:
		if id, ok := x.X.(*ast.Ident); ok {
			if t := s.types[id.Name]; t != nil {
				k, n := where(t, s.f.pkg, s.f.imp)
				return method(k, n, x.Sel.Name)
			}
			if k := pkgs[s.f.imp[id.Name]]; k != nil {
				return k.funcs[x.Sel.Name]
			}
		}
		// h.service.Method: look up the field of the receiver
		if in, ok := x.X.(*ast.SelectorExpr); ok {
			if id, ok := in.X.(*ast.Ident); ok && s.types[id.Name] != nil {
				k, n := where(s.types[id.Name], s.f.pkg, s.f.imp)
				if k == nil || k.types[n] == nil {
					return nil
				}
				t := k.types[n]
				if st, ok := t.expr.(*ast.StructType); ok {
					for _, f := range st.Fields.List {
						for _, name := range f.Names {
							if name.Name == in.Sel.Name {
								fk, fnm := where(f.Type, t.pkg, t.imp)
								return method(fk, fnm, x.Sel.Name)
							}
						}
					}
				}
			}
		}
	}
	return nil
}

func scan(f *fn, out *info, lits map[string]string, seen map[string]bool, depth int, queryOnly bool) {
	id := fmt.Sprint(f.pkg.dir, f.recv, f.decl.Name.Name, lits)
	if depth > 8 || seen[id] || f.decl.Body == nil {
		return
	}
	seen[id] = true
	s := &scope{f: f, types: map[string]ast.Expr{}, query: map[string]bool{}, req: map[string]bool{}, lits: lits}
	bind := func(l *ast.FieldList) {
		if l == nil {
			return
		}
		for _, p := range l.List {
			for _, n := range p.Names {
				s.types[n.Name] = p.Type
				s.req[n.Name] = isType(p.Type, "http.Request")
				s.query[n.Name] = isType(p.Type, "url.Values")
			}
		}
	}
	bind(f.decl.Recv)
	bind(f.decl.Type.Params)
	// declared variables first, so calls below know their types
	ast.Inspect(f.decl.Body, func(n ast.Node) bool {
		switch x := n.(type) {
		case *ast.FuncLit:
			bind(x.Type.Params)
		case *ast.ValueSpec:
			for _, name := range x.Names {
				if x.Type != nil {
					s.types[name.Name] = x.Type
				}
			}
		case *ast.AssignStmt:
			for i, l := range x.Lhs {
				name, ok := l.(*ast.Ident)
				if !ok || i >= len(x.Rhs) {
					continue
				}
				if s.isQuery(x.Rhs[i]) {
					s.query[name.Name] = true
				}
				v := x.Rhs[i]
				if u, ok := v.(*ast.UnaryExpr); ok {
					v = u.X
				}
				if c, ok := v.(*ast.CompositeLit); ok && c.Type != nil {
					s.types[name.Name] = c.Type
				}
			}
		}
		return true
	})
	body := func(e ast.Expr) {
		if u, ok := e.(*ast.UnaryExpr); ok {
			e = u.X
		}
		v, ok := e.(*ast.Ident)
		if !ok || s.types[v.Name] == nil {
			return
		}
		for k, x := range shape(s.types[v.Name], f.pkg, f.imp, 0) {
			out.Body[k] = x
		}
	}
	ast.Inspect(f.decl.Body, func(n ast.Node) bool {
		// r.MultipartForm.File["key"] and Value["key"]
		if ix, ok := n.(*ast.IndexExpr); ok && !queryOnly {
			if sel, ok := ix.X.(*ast.SelectorExpr); ok {
				if in, ok := sel.X.(*ast.SelectorExpr); ok && in.Sel.Name == "MultipartForm" {
					if k, ok := s.key(ix.Index); ok && sel.Sel.Name == "File" {
						out.Files = add(out.Files, k)
					} else if ok {
						out.Form = add(out.Form, k)
					}
				}
			}
		}
		c, ok := n.(*ast.CallExpr)
		if !ok {
			return true
		}
		name := ""
		if sel, ok := c.Fun.(*ast.SelectorExpr); ok {
			name = sel.Sel.Name
			if len(c.Args) > 0 {
				k, fixed := s.key(c.Args[0])
				switch {
				case fixed && (name == "Get" || name == "Has") && s.isQuery(sel.X):
					out.Params = add(out.Params, k)
				case fixed && name == "FormFile" && s.isReq(sel.X) && !queryOnly:
					out.Files = add(out.Files, k)
				case fixed && (name == "FormValue" || name == "PostFormValue") && s.isReq(sel.X) && !queryOnly:
					out.Form = add(out.Form, k)
				case name == "Decode" && !queryOnly:
					// json.NewDecoder(r.Body).Decode(&x)
					if d, ok := sel.X.(*ast.CallExpr); ok && len(d.Args) == 1 && s.isBody(d.Args[0]) {
						body(c.Args[0])
					}
				}
			}
		} else if id, ok := c.Fun.(*ast.Ident); ok {
			name = id.Name
		}
		// helpers that fill a struct from the request
		if !queryOnly && len(c.Args) >= 2 && (strings.Contains(name, "ValidatePayload") || name == "RequestBodyToStruct") {
			body(c.Args[len(c.Args)-1])
		}
		// json inside a form field: json.Unmarshal([]byte(r.FormValue("payload")), &x)
		if name == "Unmarshal" && !queryOnly && len(c.Args) == 2 {
			if in, ok := c.Args[0].(*ast.CallExpr); ok && len(in.Args) == 1 {
				if v, ok := in.Args[0].(*ast.CallExpr); ok && len(v.Args) == 1 {
					if sel, ok := v.Fun.(*ast.SelectorExpr); ok && sel.Sel.Name == "FormValue" && s.isReq(sel.X) {
						if k, ok := s.key(v.Args[0]); ok {
							out.Json = k
							body(c.Args[1])
						}
					}
				}
			}
		}
		// follow the request into project functions
		pass := false
		for _, a := range c.Args {
			pass = pass || s.isReq(a) || s.isQuery(a)
		}
		if t := s.callee(c); pass && t != nil {
			next, i := map[string]string{}, 0
			for _, p := range t.decl.Type.Params.List {
				for _, pn := range p.Names {
					if i < len(c.Args) {
						if k, ok := s.key(c.Args[i]); ok {
							next[pn.Name] = k
						}
					}
					i++
				}
			}
			scan(t, out, next, seen, depth+1, queryOnly)
		}
		return true
	})
}

func (s *scope) isBody(e ast.Expr) bool {
	x, ok := e.(*ast.SelectorExpr)
	return ok && x.Sel.Name == "Body" && s.isReq(x.X)
}

// field names of a struct as a tree, "[]" marks a list
func shape(e ast.Expr, k *pkg, imp map[string]string, depth int) tree {
	if depth > 8 {
		return tree{}
	}
	switch x := e.(type) {
	case *ast.StarExpr:
		return shape(x.X, k, imp, depth)
	case *ast.ArrayType:
		if id, ok := x.Elt.(*ast.Ident); ok && id.Name == "byte" {
			return tree{}
		}
		return tree{"[]": shape(x.Elt, k, imp, depth+1)}
	case *ast.Ident, *ast.SelectorExpr:
		p, n := where(x, k, imp)
		if p == nil || p.types[n] == nil {
			return tree{}
		}
		t := p.types[n]
		return shape(t.expr, t.pkg, t.imp, depth+1)
	case *ast.StructType:
		out := tree{}
		for _, f := range x.Fields.List {
			tag := ""
			if f.Tag != nil {
				raw, _ := strconv.Unquote(f.Tag.Value)
				tag = reflect.StructTag(raw).Get("json")
			}
			tag = strings.Split(tag, ",")[0]
			if tag == "-" {
				continue
			}
			sub := shape(f.Type, k, imp, depth+1)
			// embedded struct, its fields belong to the parent
			if len(f.Names) == 0 && tag == "" {
				for a, b := range sub {
					out[a] = b
				}
				continue
			}
			for _, n := range f.Names {
				if !n.IsExported() {
					continue
				}
				if key := tag; key != "" {
					out[key] = sub
				} else {
					out[n.Name] = sub
				}
			}
		}
		return out
	}
	return tree{}
}

// ---------- routes ----------

var variable = regexp.MustCompile(`\{([^}:]+)(:[^}]*)?\}`)

type walker struct {
	f     *fn
	types map[string]ast.Expr
	mw    *pkg
}

// middlewares of r.With(a, b).Get
func (w *walker) with(e ast.Expr) (out []ast.Expr) {
	if c, ok := e.(*ast.CallExpr); ok {
		if sel, ok := c.Fun.(*ast.SelectorExpr); ok && sel.Sel.Name == "With" {
			return append(w.with(sel.X), c.Args...)
		}
	}
	return nil
}

func (w *walker) block(b *ast.BlockStmt, prefix string, mids []ast.Expr) {
	mids = append([]ast.Expr{}, mids...)
	for _, st := range b.List {
		x, ok := st.(*ast.ExprStmt)
		if !ok {
			// routes behind an if still count
			if i, ok := st.(*ast.IfStmt); ok {
				w.block(i.Body, prefix, mids)
			}
			continue
		}
		c, ok := x.X.(*ast.CallExpr)
		if !ok {
			continue
		}
		sel, ok := c.Fun.(*ast.SelectorExpr)
		if !ok || len(c.Args) == 0 {
			continue
		}
		own := append(append([]ast.Expr{}, mids...), w.with(sel.X)...)
		pat, _ := text(c.Args[0])
		switch name := sel.Sel.Name; {
		case name == "Use":
			mids = append(mids, c.Args...)
		case name == "Group" || (name == "Route" && len(c.Args) == 2):
			if l, ok := c.Args[len(c.Args)-1].(*ast.FuncLit); ok {
				w.block(l.Body, prefix+pat, own)
			}
		case verbs[name] != "" && len(c.Args) == 2:
			w.endpoint(verbs[name], prefix+pat, c.Args[1], own)
		}
	}
}

func (w *walker) endpoint(verb, pat string, h ast.Expr, mids []ast.Expr) {
	sel, ok := h.(*ast.SelectorExpr)
	if !ok {
		return
	}
	id, ok := sel.X.(*ast.Ident)
	if !ok || w.types[id.Name] == nil {
		return
	}
	k, owner := where(w.types[id.Name], w.f.pkg, w.f.imp)
	out := &info{Params: []string{}, Files: []string{}, Form: []string{}, Body: tree{}, Excel: []string{}}
	if f := method(k, owner, sel.Sel.Name); f != nil {
		scan(f, out, map[string]string{}, map[string]bool{}, 0, false)
	} else {
		fmt.Fprintln(os.Stderr, "handler not found:", verb, pat, id.Name+"."+sel.Sel.Name)
	}
	for _, m := range mids {
		if c, ok := m.(*ast.CallExpr); ok {
			m = c.Fun
		}
		if s, ok := m.(*ast.SelectorExpr); ok && w.mw != nil {
			for _, f := range w.mw.methods[s.Sel.Name] {
				scan(f, out, map[string]string{}, map[string]bool{}, 0, true)
			}
		}
	}
	// chi serves a sub router with and without the last slash
	p := variable.ReplaceAllString(regexp.MustCompile(`/+`).ReplaceAllString(pat, "/"), "<$1>")
	p = strings.Trim(p, "/")
	if p == "" {
		return
	}
	if routes[p] == nil {
		routes[p] = &route{View: p, Methods: map[string]*info{}}
	}
	routes[p].Methods[verb] = out
}

func main() {
	load(os.Args[1])
	k := pkgs[os.Args[2]]
	if k == nil {
		fail(fmt.Errorf("route package %s not found", os.Args[2]))
	}
	for _, f := range k.funcs {
		w := &walker{f: f, types: map[string]ast.Expr{}}
		for _, p := range f.decl.Type.Params.List {
			for _, n := range p.Names {
				w.types[n.Name] = p.Type
			}
		}
		w.mw = pkgs[f.imp["middleware"]]
		if f.decl.Body != nil {
			w.block(f.decl.Body, "", nil)
		}
	}
	fail(json.NewEncoder(os.Stdout).Encode(routes))
}
