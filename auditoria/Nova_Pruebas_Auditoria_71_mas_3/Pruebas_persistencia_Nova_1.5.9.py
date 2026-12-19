"""Offline: pruebas de persistencia y recuperación global, sin envíos reales."""
import os,pathlib,importlib.util,unittest,time,tempfile,copy
from unittest.mock import patch
ROOT=pathlib.Path(__file__).resolve().parents[1]
P=pathlib.Path(os.environ.get('NOVA_UNDER_TEST',str(ROOT/'upload/obenus-nova-1.5.9.py')))
spec=importlib.util.spec_from_file_location('nova159',P);n=importlib.util.module_from_spec(spec);spec.loader.exec_module(n)
D='cuchilleriasimon.es'; D2='other.test'
def domain(name=D,logs=None):return dict(name=name,monitor=True,logs=logs or [],wordpress=False)
def state(domains=None):return {'web_health':{'domains':domains or [domain()],'last_discover':time.time(),'last_logs':1000,'last_http':1000,'baseline_done':True,'log_backlog':False}}
def cycle(s,now=1001,force=None):
    p={};dt={}
    with patch.object(n,'_wh_global_logs',return_value=[]):
        n.run_web_health({'web_health_enabled':True},s,lambda k,m,t:p.update({k:dict(message=m,threshold=t)}),dt,now=now,force=force)
    return p
class Persist(unittest.TestCase):
    def setUp(self):
        p=patch.object(n,'_WH_TEST_ALLOW_PREFIXES',(tempfile.gettempdir(),));p.start();self.addCleanup(p.stop)
        n._WH_LINE_HOLD.clear()
    def test_modsec_ack_and_mute_survive_disk(self):
        with tempfile.TemporaryDirectory() as d,patch.object(n,'STATE',pathlib.Path(d)/'state'),patch.object(n,'STATE_LOCK',pathlib.Path(d)/'lock'):
            p=pathlib.Path(d)/'error.log';p.write_text('')
            s=state([domain(logs=[str(p)])]);w=s['web_health']
            _,c,_=n.web_health_read_incremental(str(p),{},4096);w['cursors']={str(p):c}
            p.write_text('ModSecurity: Output filter: Response body too large (over limit of 1048576)\n')
            cycle(s,1061,{'logs':True})
            old=n.web_health_incident_id('modsec_body',D)
            s['alerts']={old:{'message':'WAF','notified':True,'normal':0}}
            s['acks']={old:{'at':1061}}
            s['mutes']={old:{'until':time.time()+3600}}
            n.write_json(n.STATE,s)
            with p.open('a') as f:f.write('AH01075: Error dispatching request to : (passing brigade to output filters)\n')
            problems=cycle(s,1121,{'logs':True})
            with patch.object(n,'telegram'),patch.object(n,'report_line'):
                n.apply_alert_transitions({'web_health_enabled':True},s,problems,1121,False)
            new=next(iter(w['incidents']))
            self.assertIn(new,s['acks'])
            self.assertIn(new,s['mutes'])
            got=n.persist_state(s,scope='web')
            self.assertIn(new,got['acks'],'ACK migrado en memoria vuelve al ID viejo en disco')
            self.assertIn(new,got['mutes'])
            self.assertNotIn(old,got['acks'])
            self.assertNotIn(old,got['mutes'])
    def test_global_recovery_cancel_on_single_failing_domain(self):
        s=state([domain(),domain(D2)]);w=s['web_health'];k='web_multi_domain_down'
        w['verified_recoveries']=[k]
        w['history']=[dict(id=k,domain=D+','+D2,affected=[D,D2],rule_id='multi_domain',status='resuelta',title='test',severity='high',resolved_at=1000)]
        s['alerts']={k:{'message':'old','notified':True,'normal':1}}
        def probe(url,*a,**kw):
            bad=D in url
            return dict(ok=not bad,status=500 if bad else 200,final_status=500 if bad else 200,error='HTTP 500' if bad else None,error_class='http_500' if bad else None,sample_ts=1001)
        with patch.object(n,'web_health_http_probe',side_effect=probe):
            problems=cycle(s,1001,{'http':True})
        calls=[]
        with patch.object(n,'telegram',side_effect=lambda *a,**kw:calls.append(a[1])),patch.object(n,'report_line'):
            n.apply_alert_transitions({'web_health_enabled':True},s,problems,1001,False)
        self.assertIn(k,s['alerts'],'un dominio afectado falla: recuperación multidominio no válida')
        self.assertFalse(calls)
    def test_cli_web_persist_preserves_newer_host_data(self):
        with tempfile.TemporaryDirectory() as d,patch.object(n,'STATE',pathlib.Path(d)/'state'),patch.object(n,'STATE_LOCK',pathlib.Path(d)/'lock'):
            disk={'alerts':{'disk_root':{'message':'new host'},'s3_test':{'message':'S3'}},'web_health':{},'last_run':123,'advanced_details':{'new':True}}
            n.write_json(n.STATE,disk)
            local={'alerts':{'disk_root':{'message':'old host'},'web_test':{'message':'new web'}},'web_health':{'checked':True},'last_run':10,'advanced_details':{'old':True}}
            got=n.persist_state(local,scope='web')
            self.assertEqual(got['alerts']['disk_root'],disk['alerts']['disk_root'])
            self.assertEqual(got['alerts']['s3_test'],disk['alerts']['s3_test'])
            self.assertEqual(got['last_run'],123)
            self.assertEqual(got['advanced_details'],{'new':True})
            self.assertIn('web_test',got['alerts'])
if __name__=='__main__':unittest.main(verbosity=2)
