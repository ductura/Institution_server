import sys; sys.path.insert(0,__import__("os").environ["WORK"] + "/"); from r2 import *
rows=re.findall(r"<w:tr>.*?</w:tr>",b[i],re.S)
def tab(f): 
    n=iter(range(99)); return unit.replace(b[i],re.sub(r"<w:tr>.*?</w:tr>",lambda m:f(next(n),m[0]),b[i],flags=re.S))
kn=lambda r:r.replace("<w:pPr><w:keepLines/>","<w:pPr><w:keepNext/><w:keepLines/>") if "<w:keepLines/>" in r else r.replace("<w:pPr>","<w:pPr><w:keepNext/>") if "<w:pPr>" in r else r.replace("<w:p>","<w:p><w:pPr><w:keepNext/></w:pPr>")
print(rows[1][:400])
V={"base":unit,
"nohead":unit.replace("<w:tblHeader/>",""),
"nocant":unit.replace("<w:cantSplit/>",""),
"nocant_nokl":unit.replace("<w:cantSplit/>","").replace("<w:keepLines/>",""),
"nokl":unit.replace("<w:keepLines/>",""),
"cantfirst":tab(lambda n,r:r.replace("<w:tblHeader/>","<w:cantSplit/><w:tblHeader/>")),
"kn0":tab(lambda n,r:kn(r) if n==0 else r),
"kn01":tab(lambda n,r:kn(r) if n<2 else r),
"kn1":tab(lambda n,r:kn(r) if n==1 else r),
"knall":tab(lambda n,r:kn(r) if n<len(rows)-1 else r),
"row1free":tab(lambda n,r:r.replace("<w:cantSplit/>","") if n==1 else r),
"row2free":tab(lambda n,r:r.replace("<w:cantSplit/>","") if n==2 else r),
}
for n,u in V.items(): trial("v"+n,u,12300,13400,1)
