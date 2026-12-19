"""Pruebas adicionales offline, exclusivamente con datos sintéticos."""
import os,pathlib,importlib.util,unittest,time,tempfile,json
from unittest.mock import patch
ROOT=pathlib.Path(__file__).resolve().parents[1]
P=pathlib.Path(os.environ.get('NOVA_UNDER_TEST',str(ROOT/'upload/obenus-nova-1.5.8.py')))
spec=importlib.util.spec_from_file_location('nova158',P);n=importlib.util.module_from_spec(spec);spec.loader.exec_module(n)
D='cuchilleriasimon.es'
def domain(logs=None):return dict(name=D,monitor=True,logs=logs or [],wordpress=False)
def state(logs=None):
    return {'web_health':{'domains':[domain(logs)],'last_discover':time.time(),'last_logs':1000,'last_http':1000,'baseline_done':True,'log_backlog':False}}
def cycle(s,now=1001,cfg=None,force=None):
    p={};dt={}
    with patch.object(n,'_wh_global_logs',return_value=[]):
        n.run_web_health(dict({'web_health_enabled':True},**(cfg or {})),s,lambda k,m,t:p.update({k:dict(message=m,threshold=t)}),dt,now=now,force=force)
    return p,dt
def seed(s,rule='php_warning',**kw):
    k=n.web_health_incident_id(rule,D)
    s['web_health'].setdefault('incidents',{})[k]=dict(dict(id=k,domain=D,rule_id=rule,title='test',severity='medium',count=20,first_seen=950,last_seen=980,ok_streak=0,status='activa'),**kw)
    return k
def fail(*a,**kw):return dict(ok=False,status=500,final_status=500,error='HTTP 500',error_class='http_500',sample_ts=1001)
class Limits(unittest.TestCase):
    def setUp(self):
        p=patch.object(n,'_WH_TEST_ALLOW_PREFIXES',(tempfile.gettempdir(),));p.start();self.addCleanup(p.stop)
        n._WH_LINE_HOLD.clear()
    def test_s3_preserves_absence_of_web_module(self):
        with tempfile.TemporaryDirectory() as d,patch.object(n,'STATE',pathlib.Path(d)/'state'),patch.object(n,'STATE_LOCK',pathlib.Path(d)/'lock'):
            n.write_json(n.STATE,{'alerts':{'disk_root':{'message':'disk'}},'acks':{}})
            got=n.persist_state({'alerts':{'s3_test':{}}},include_s3=True)
            self.assertNotIn('web_health',got)
    def test_s3_preserves_malformed_web_state_without_crashing(self):
        with tempfile.TemporaryDirectory() as d,patch.object(n,'STATE',pathlib.Path(d)/'state'),patch.object(n,'STATE_LOCK',pathlib.Path(d)/'lock'):
            n.write_json(n.STATE,{'alerts':{},'web_health':None})
            got=n.persist_state({'alerts':{'s3_test':{}}},include_s3=True)
            self.assertIn('s3_test',got['alerts'])
    def test_modsec_upgrade_does_not_orphan_alert_ack(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'error.log';p.write_text('')
            s=state([str(p)]);w=s['web_health'];_,c,_=n.web_health_read_incremental(str(p),{},4096);w['cursors']={str(p):c}
            p.write_text('ModSecurity: Output filter: Response body too large (over limit of 1048576)\n')
            problems,_=cycle(s,1061,force={'logs':True})
            old=n.web_health_incident_id('modsec_body',D)
            s['alerts']={old:{'message':'WAF','notified':True,'normal':0}}
            s['acks']={old:{'at':1061}}
            with p.open('a') as f:f.write('AH01075: Error dispatching request to : (passing brigade to output filters)\n')
            problems,_=cycle(s,1121,force={'logs':True})
            with patch.object(n,'telegram'),patch.object(n,'report_line'):
                n.apply_alert_transitions({'web_health_enabled':True},s,problems,1121,False)
            self.assertNotIn(old,s['alerts'],'the standalone alert is orphaned')
            self.assertEqual(len([v for v in s['alerts'] if v.startswith('web_')]),1)
            self.assertIn(next(iter(w['incidents'])),s['acks'])
    def test_long_line_followed_by_crlf_record(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'error.log';p.write_bytes(b'')
            _,c,_=n.web_health_read_incremental(str(p),{},4096)
            # CR followed by LF plus subsequent normal record, then LF-only separator.
            p.write_bytes(b'x'*5000+b'\nPHP Fatal error: should survive\r\nnormal\n')
            lines=[]
            for _ in range(5):
                l,c,_=n.web_health_read_incremental(str(p),c,4096);lines.extend(l);c=n._wh_persist_cursor(str(p),c)
            self.assertTrue('PHP Fatal error: should survive' in lines, 'fatal immediately following truncated line was lost')
    def test_double_rotation_while_first_drains(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'error.log';p.write_text('')
            _,c,_=n.web_health_read_incremental(str(p),{},4096)
            p.write_text('normal\n'*1800+'PHP Fatal error: first inode\n')
            p.rename(p.with_suffix('.1'));p.write_text('PHP Fatal error: second inode\n')
            lines,c,_=n.web_health_read_incremental(str(p),c,4096);c=n._wh_persist_cursor(str(p),c)
            p.with_suffix('.1').rename(p.with_suffix('.2'));p.rename(p.with_suffix('.1'));p.write_text('PHP Fatal error: third inode\n')
            for _ in range(7):
                l,c,_=n.web_health_read_incremental(str(p),c,4096);lines.extend(l);c=n._wh_persist_cursor(str(p),c)
            self.assertTrue('PHP Fatal error: first inode' in lines, 'first rotated inode tail lost')
            self.assertTrue('PHP Fatal error: second inode' in lines, 'second rotated inode tail lost')
            self.assertTrue('PHP Fatal error: third inode' in lines, 'current inode record lost')
    def test_initial_baseline_not_repeated_after_partial(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'error.log';p.write_text('')
            _,c,_=n.web_health_read_incremental(str(p),{},4096,baseline=True)
            p.write_text('PHP Fatal error: after first baseline\n')
            l,c,_=n.web_health_read_incremental(str(p),c,4096,baseline=True)
            self.assertIn('PHP Fatal error: after first baseline',l)
    def test_pending_recovery_cancel_on_first_failed_probe(self):
        s=state();w=s['web_health'];k=n.web_health_incident_id('http_local',D)
        w['verified_recoveries']=[k];w['http_fail']={D:0}
        s['alerts']={k:{'message':'old','notified':True,'normal':1}}
        with patch.object(n,'web_health_http_probe',side_effect=fail):
            problems,_=cycle(s,1001,force={'http':True})
        calls=[]
        with patch.object(n,'telegram',side_effect=lambda *a,**kw:calls.append(a[1])),patch.object(n,'report_line'):
            n.apply_alert_transitions({'web_health_enabled':True},s,problems,1001,False)
        self.assertIn(k,s['alerts'],'HTTP failed, cannot deliver recovery')
        self.assertFalse(calls)
if __name__=='__main__':unittest.main(verbosity=2)
