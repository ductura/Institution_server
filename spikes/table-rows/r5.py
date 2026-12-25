from r4 import *
F,h,t,us=units(T+"shapes-0.docx"); print(len(us))
sweep("now",F,h,t,us,lambda u:u)
sweep("row1",F,h,t,us,row1)
sweep("row1head",F,h,t,us,lambda u:row1(head(u)))
