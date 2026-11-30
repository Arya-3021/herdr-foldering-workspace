"""Refresh cached terminal paints once after this app process reconnects to the core."""
import json,os,pathlib,subprocess,sys,time
root=pathlib.Path(os.environ.get('HERDR_APP_HOME') or pathlib.Path.home()/'.config/herdr-app')
stamp=root/'foldering-workspace-refresh.json'
def pid():
 r=subprocess.run(['pgrep','-a','-x','Herdr'],capture_output=True,text=True)
 return r.stdout.strip() if r.returncode==0 else ''
if len(sys.argv)==1:
 current=pid()
 if not current:sys.exit()
 try:
  if json.loads(stamp.read_text()).get('pid')==current:sys.exit()
 except (OSError,ValueError):pass
 tmp=stamp.with_suffix('.tmp');tmp.write_text(json.dumps({'pid':current}));os.replace(tmp,stamp)
 subprocess.Popen([sys.executable,__file__,current],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
else:
 time.sleep(.7)
 if pid()!=sys.argv[1]:sys.exit()
 r=subprocess.run(['herdr-app','status'],capture_output=True,text=True)
 if r.returncode or json.loads(r.stdout).get('layout')!='foldering-workspace':sys.exit()
 for name in ['main','foldering-workspace']:
  subprocess.run(['herdr-app','do','layout.switch',json.dumps({'name':name})],capture_output=True,timeout=10,check=True)
  if name=='main':time.sleep(.25)
