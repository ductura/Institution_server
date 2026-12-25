import sys,os; sys.path.insert(0,__import__("os").environ["WORK"] + "/"); from red import *
os.environ["PYTHONUNBUFFERED"]="1"
STEP=int(os.environ.get("STEP","4"))
def units(f):
    F=load(f); h,b,t=parts(F["word/document.xml"].decode()); out=[]
    for i,p in enumerate(b):
        if not p.startswith("<w:tbl>"): continue
        pre=b[i-1] if 'w:val="Caption"' in b[i-1] else ""; post=b[i+1] if i+1<len(b) else ""
        out.append((re.sub("<w:pageBreakBefore/>","",pre)+re.sub("<w:pageBreakBefore/>","",p)+post))
    return F,h,t,out
def count(u): return "".join(re.findall(r"<w:t[^>]*>([^<]*)",u)).count("q")
fill=lambda X:f'<w:p><w:pPr><w:pageBreakBefore/><w:spacing w:before="0" w:after="0" w:line="{X}" w:lineRule="exact"/></w:pPr><w:r><w:t>START{X} </w:t></w:r></w:p>'
def sweep(name,F,h,t,us,mod,lo=6500,hi=13950):
    jobs=list(enumerate(us))
    def one(j):
        n,u=j; u=mod(u); e=count(u); xs=range(lo+n%STEP,hi,STEP); d=T+f"redw/{name}_{n%4}"
        run(F,h+"".join(fill(X)+u for X in xs)+t,f"{name}_{n%4}")
        s=subprocess.run(["pdftotext","-raw",d+"/a.pdf","-"],capture_output=True,text=True).stdout
        P=re.split("START",s)[1:]; assert len(P)==len(xs),(len(P),len(xs))
        bad=[(int(re.match(r"\d+",q)[0]),e-q.count("q")) for q in P if q.count("q")!=e]
        return n,bad
    res=[]
    def lane(k): return [one(j) for j in jobs if j[0]%4==k]
    with cf.ThreadPoolExecutor(4) as ex: res=sorted(sum(ex.map(lane,range(4)),[]))
    bad=[(n,len(x),x[0]) for n,x in res if x]
    print(name,"shapes",len(us),"with loss",len(bad),bad[:14],flush=True); return bad
def rowsmod(f):
    def g(u):
        k=[0]
        def s(m): r=f(k[0],m[0]); k[0]+=1; return r
        return re.sub(r"<w:tr>.*?</w:tr>",s,u,flags=re.S)
    return g
def kl(r): 
    r=re.sub(r"<w:p>(?!<w:pPr>)","<w:p><w:pPr><w:keepLines/></w:pPr>",r)
    return re.sub(r"<w:pPr>(<w:keepNext/>)?(?!<w:keepLines/>)",lambda m:"<w:pPr>"+(m[1] or "")+"<w:keepLines/>",r)
def rep(r): # heading always repeated
    return r
def head(u):
    m=re.search(r"<w:tr>.*?</w:tr>",u,re.S)[0]
    if "<w:b/>" not in m or "tblHeader" in m: return u
    return u.replace(m,m.replace("<w:tr>","<w:tr><w:trPr><w:tblHeader/></w:trPr>",1),1)
row1=rowsmod(lambda n,r:kl(r.replace("<w:cantSplit/>","").replace("<w:trPr></w:trPr>","")) if n==1 else r)
