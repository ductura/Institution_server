import sys; sys.path.insert(0,__import__("os").environ["WORK"] + "/"); from red import *
F=load(T+"red-1.docx"); x=F["word/document.xml"].decode(); h,b,t=parts(x)
print(t[:300])
i=next(i for i,p in enumerate(b) if "r46q" in p)
unit=b[i-1]+b[i]+"<w:p></w:p>"
def lost(pdf,exp):
    t=subprocess.run(["pdftotext","-raw",pdf,"-"],capture_output=True,text=True).stdout
    out=[]
    for s in re.split(r"START",t)[1:]:
        n=int(re.match(r"(\d+)",s)[1]); g=s.count("q")
        if g!=exp: out.append((n,exp-g))
    return out
def trial(name,unit,lo=9000,hi=13400,step=5,chunks=8,fill=lambda X:f'<w:p><w:pPr><w:pageBreakBefore/><w:spacing w:before="0" w:after="0" w:line="{X}" w:lineRule="exact"/></w:pPr><w:r><w:t>START{X} </w:t></w:r></w:p>'):
    exp=len(re.findall(r"q",unit and "".join(re.findall(r"<w:t[^>]*>([^<]*)",unit)))); xs=list(range(lo,hi,step))
    def one(c):
        d=T+f"redw/{name}{c}"; body="".join(fill(X)+unit for X in xs[c::chunks])
        run(F,h+body+t,f"{name}{c}"); return lost(d+"/a.pdf",exp)
    with cf.ThreadPoolExecutor(4) as ex: r=sorted(sum(ex.map(one,range(chunks)),[]))
    print(name,"trials",len(xs),"lost in",len(r),r[:6],r[-3:]); return r
if __name__=="__main__":
    trial("base",unit)
    trial("nocapkeep",unit.replace("<w:keepNext/>","",1))
