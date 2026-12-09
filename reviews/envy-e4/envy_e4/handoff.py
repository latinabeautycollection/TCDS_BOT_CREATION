"""Strict correlation-hint output; never asserts PQP-verified associations."""
from .core import Reject

def unattributed_hint(event):
    attrs=event.get('attributes',{})
    request=attrs.get('request_id')
    if request is not None and (not isinstance(request,str) or len(request)>128):raise Reject('BAD_CORRELATION_HINT')
    return {
      'version':'1',
      'sensor_id':event['sensor_id'],
      'producer_event_id':event['producer_event_id'],
      'canonical_sha256':event['canonical_sha256'],
      'hints':{'request_id':request,'flow_id':None,'event_time_utc':event['event_time_utc']},
      'correlation_status':'UNATTRIBUTED',
      'session_id':None,
      'run_id':None
    }
