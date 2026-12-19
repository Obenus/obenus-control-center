import os, pathlib, importlib.util, unittest, time, tempfile, contextlib, io, types, json
from unittest.mock import patch
ROOT=pathlib.Path(__file__).resolve().parents[1]
P=pathlib.Path(os.environ.get('NOVA_1_5_3',str(ROOT/'upload/obenus-nova-1.5.3.py')))
s=importlib.util.spec_from_file_location('nova153',P);n=importlib.util.module_from_spec(s);s.loader.exec_module(n)
D='cuchilleriasimon.es'
def domain(name=D):return dict(name=name,monitor=True,logs=[],wordpress=False)
def state(domains=None):
    return {'web_health':{'domains':domains or [domain()],'last_discover':time.time(),'last_logs':1000,'last_http':1000,'baseline_done':True}}
def cycle(s,now=1001,cfg=None,force=None):
    p={};dt={}
    with patch.object(n,'_wh_global_logs',return_value=[]):
        n.run_web_health(dict({'web_health_enabled':True},**(cfg or {})),s,lambda k,m,t:p.update({k:dict(message=m,threshold=t)}),dt,now=now,force=force)
    return p,dt
def ok(*a,**k):return dict(ok=True,status=200,final_status=200,error=None,sample_ts=time.time())
def fail(*a,**k):return dict(ok=False,status=500,final_status=500,error='HTTP 500',error_class='http_500',sample_ts=time.time())
class Integration(unittest.TestCase):
    def setUp(self):
        p=patch.object(n,'_WH_TEST_ALLOW_PREFIXES',(tempfile.gettempdir(),));p.start();self.addCleanup(p.stop)
        n._WH_LINE_HOLD.clear()
    def test_raw_endpoint_key(self):
        s=state()
        with patch.object(n,'web_health_http_probe',side_effect=ok):
            cycle(s,cfg={'web_health_extra_urls':{D:['https://'+D+'/app?token=synthetic_secret']}},force={'http':True})
        self.assertNotIn('synthetic_secret',json.dumps(s))
    def test_long_partial_line_across_persisted_cycles(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'error.log';p.write_text('')
            _,c,_=n.web_health_read_incremental(str(p),{},4096)
            p.write_text('PHP Fatal error: '+'x'*5000+'\n')
            lines=[]
            for _ in range(3):
                l,c,_=n.web_health_read_incremental(str(p),c,4096);lines.extend(l);c=n._wh_persist_cursor(str(p),c)
            self.assertTrue(any('PHP Fatal error' in x for x in lines),'long line never progresses')
    def test_rotation_large_unread_tail(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'error.log';p.write_text('')
            _,c,_=n.web_health_read_incremental(str(p),{},4096)
            p.write_text('normal\n'*900+'PHP Fatal error: final old record\n')
            p.rename(p.with_suffix('.1'));p.write_text('new\n')
            lines=[]
            for _ in range(3):
                l,c,_=n.web_health_read_incremental(str(p),c,4096);lines.extend(l);c=n._wh_persist_cursor(str(p),c)
            self.assertIn('PHP Fatal error: final old record',lines)
    def test_manual_web_does_not_clear_nonweb_alert(self):
        s=state();s['alerts']={'disk_root':{'message':'Disk full','notified':True,'normal':1}}
        args=types.SimpleNamespace(web_health=True,web_health_dry_run=False)
        calls=[]
        with patch.object(n,'read_json',side_effect=lambda p,d: {'web_health_enabled':True} if p==n.CONFIG else s),patch.object(n,'run_web_health'),patch.object(n,'persist_state'),patch.object(n,'telegram',side_effect=lambda *a,**kw:calls.append(a[1])),patch.object(n,'report_line'),contextlib.redirect_stdout(io.StringIO()):
            n._web_health_cli_body(args)
        self.assertIn('disk_root',s['alerts']);self.assertFalse(calls)
    def test_ack_migration_persisted(self):
        s=state();old='web_http_'+D;new=n.web_health_incident_id('http_local',D)
        s['web_health']['incidents']={old:{'id':old,'domain':D,'rule_id':'http_local'}}
        s['alerts']={old:{'message':'test','notified':True}};s['acks']={old:{'at':1000}}
        with tempfile.TemporaryDirectory() as d,patch.object(n,'STATE',pathlib.Path(d)/'state'),patch.object(n,'STATE_LOCK',pathlib.Path(d)/'lock'):
            n.write_json(n.STATE,s)
            n._wh_migrate_ids(s)
            got=n.persist_state(s)
            self.assertIn(new,got['acks'])
    def test_buffer_count_unrelated_event(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'error.log';p.write_text('')
            s=state([dict(domain(),logs=[str(p)])]);w=s['web_health']
            _,c,_=n.web_health_read_incremental(str(p),{},4096);w['cursors']={str(p):c}
            p.write_text('PHP Fatal error: test\n');cycle(s,1061,force={'logs':True})
            k=n.web_health_incident_id('php_fatal',D)
            count=w['incidents'][k]['count']
            with p.open('a') as f:f.write('PHP Warning: unrelated\n')
            cycle(s,1121,force={'logs':True})
            self.assertEqual(w['incidents'][k]['count'],count)
    def test_buffer_pair_not_two_open(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'error.log';p.write_text('')
            s=state([dict(domain(),logs=[str(p)])]);w=s['web_health']
            _,c,_=n.web_health_read_incremental(str(p),{},4096);w['cursors']={str(p):c}
            p.write_text('ModSecurity: Output filter: Response body too large (over limit of 1048576)\n');cycle(s,1061,force={'logs':True})
            with p.open('a') as f:f.write('AH01075: Error dispatching request to : (passing brigade to output filters)\n')
            cycle(s,1121,force={'logs':True})
            self.assertEqual(len([v for v in w['incidents'].values() if v['rule_id'] in ('modsec_body','corr_modsec_body')]),1)
    def test_stale_recovery_removed_on_reopen(self):
        s=state();w=s['web_health'];k=n.web_health_incident_id('http_local',D)
        w['verified_recoveries']=[k];w['http_fail']={D:1}
        s['alerts']={k:{'message':'old','notified':True,'normal':1}}
        with patch.object(n,'web_health_http_probe',side_effect=fail):
            cycle(s,1001,force={'http':True})
        self.assertNotIn(k,w['verified_recoveries'])
    def test_disabled_no_pending_recovery_delivery(self):
        s=state();w=s['web_health'];k=n.web_health_incident_id('http_local',D)
        w['verified_recoveries']=[k];s['alerts']={k:{'message':'old','notified':True,'normal':1}}
        p,_=cycle(s,cfg={'web_health_enabled':False})
        calls=[]
        with patch.object(n,'telegram',side_effect=lambda *a,**kw:calls.append(a[1])),patch.object(n,'report_line'):
            n.apply_alert_transitions({},s,p,1001,False)
        self.assertFalse(calls)
    def test_telegram_failure_retry(self):
        s=state();w=s['web_health'];k=n.web_health_incident_id('http_local',D)
        w['verified_recoveries']=[k];s['alerts']={k:{'message':'old','notified':True,'normal':1}}
        calls=[]
        def deliver(*a,**kw):
            calls.append(a[1])
            if len(calls)==1:raise IOError('simulated')
        with patch.object(n,'telegram',side_effect=deliver),patch.object(n,'report_line'):
            n.apply_alert_transitions({},s,{},1001,False)
            self.assertIn(k,s['alerts'])
            n.apply_alert_transitions({},s,{},1002,False)
            self.assertNotIn(k,s['alerts'])
        self.assertEqual(len(calls),2)
    def test_cgnat_blocked(self):self.assertTrue(n._wh_ip_blocked('100.64.0.1',set()))
if __name__=='__main__':unittest.main(verbosity=2)
