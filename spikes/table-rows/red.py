import zipfile,re,subprocess,sys,os,concurrent.futures as cf,itertools
T=__import__("os").environ["WORK"] + "/"
def load(f):
    z=zipfile.ZipFile(f); return {n:z.read(n) for n in z.namelist()}
def parts(x):
    a=x.index("<w:body>")+8; b=x.rindex("<w:sectPr"); body=x[a:b]
    out=re.findall(r"<w:tbl>.*?</w:tbl>|<w:p>.*?</w:p>|<w:p [^>]*>.*?</w:p>|<w:p/>",body,re.S)
    return x[:a],out,x[b:]
def run(files,x,tag):
    d=T+"redw/"+tag; os.makedirs(d,exist_ok=True)
    with zipfile.ZipFile(d+"/a.docx","w",zipfile.ZIP_DEFLATED) as z:
        for n,c in files.items(): z.writestr(n,x.encode() if n=="word/document.xml" else c)
    subprocess.run(["soffice","--headless",f"-env:UserInstallation=file://{T}lo_{tag}","--convert-to","pdf","--outdir",d,d+"/a.docx"],capture_output=True)
    t=subprocess.run(["pdftotext","-raw",d+"/a.pdf","-"],capture_output=True,text=True).stdout
    return len(re.findall("q",x and "".join(re.findall(r"<w:t[^>]*>([^<]*)",x))))-t.count("q"), t.count("\f")
