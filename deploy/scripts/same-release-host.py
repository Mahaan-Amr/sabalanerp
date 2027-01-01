#!/usr/bin/env python3
"""Root-only, socket-activated recovery of an explicitly armed ERP release."""
from datetime import datetime
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import socket
import stat
import struct
import subprocess
import sys
import time
from urllib.parse import unquote

spec = importlib.util.spec_from_file_location('owner', Path(__file__).with_name('backend-runtime-owner.py'))
owner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(owner)
require = owner.require
NATIVE_OBSERVER = Path(__file__).resolve().with_name('native_postgres.py')


# Pin only the reviewed paper controller commit, never a target from the rollback row.
PAPER_TARGET = 'c7cc8358d2a742f1d1623508d14060eabdbc0585'

REQUIRED_GATES = {
    'postgres-query-and-isolated-write','migration-history','shipment-statement-runtime-state',
    'contract-financial-evidence','retired-inquiry-archive','backend-readiness','frontend-health',
    'retired-inquiry-ingress','nginx-health','contracts-storage','hr-storage','accounting-storage',
    'dispatch-storage','support-storage','performance-export-storage','uploads-storage',
    'database-file-references','checkpoint-manifest','database-connection-capacity'
}


def accounting_return(release, observed, state):
    # A rollback to a different commit needs the original remote-verified
    # operation, its completed catalog exchange and the full rollback gates.
    rows = []
    for row in observed['rollbacks'] or []:
        if row['id'] == 'deploy-20270101T190524Z-6436688f369b331a-release':
            # The signed reader return and rollback gates are verified in collect.
            # This return preceded the migration child and had no database exchange.
            require(row['finalized'] is False and row['target'] == 'e95bb9b9fe546efff1377e3347a08686d5ea6e03'
                    and row['checksum'] == '25dc1c45776fb5648ae9ef6daddc8aff687e902f04120f8b972f6d55fec468c3'
                    and row['source'] == dict(name='sabalanerp', oid=release['oid'],
                                              systemIdentifier=release['system']))
        elif row['target'] != release['commit']:
            rows.append(row)
    if not rows:
        return None
    after = dict(name='sabalanerp', oid=release['oid'], systemIdentifier=release['system'])
    pin = file_digest(POSTGRES_PIN)
    enrollment = file_digest(SCRIPTS/'native-recovery.json')
    require(enrollment == release['native']['enrollmentSha256'])
    rows.sort(key=lambda r:r['id'], reverse=True)
    current_catalog = release['commit']=='f0957f6366df809c5e1ef52571d3385f98a383c9'
    day_catalog = release['commit']=='d641446529dbdae284727b0f813492dc1ef17e1b'
    direct = day_catalog or current_catalog or release['commit']=='b3a29e1f2b24c0119cf0275d1064ea3ec21e9a62'
    if direct:
        require(len(rows)==1)
    else:
        require(2 <= len(rows) <= 3 and rows[-1]['id'] == 'deploy-20261224T000217Z-dc37e8b390169fd8-release'
                and rows[-2]['id'] == 'deploy-20261224T011634Z-d6d68587d7044c8e-release'
                and rows[-2]['checksum'] == '720f997c9e5a4f057c6afdb8c3b34bd104a5b038524d5d135e1ce0ee8a26eb92')
    for row in rows:
        before = row['source']
        if direct:
            key = row['id']
            expected = 'd641446529dbdae284727b0f813492dc1ef17e1b' if current_catalog else 'f0957f6366df809c5e1ef52571d3385f98a383c9'
            if day_catalog:
                require(re.fullmatch('[a-f0-9]{40}', PAPER_TARGET) and PAPER_TARGET != release['commit'])
                expected = PAPER_TARGET
            require(row['target']==expected
                    and row['finalized'] is True and key=='deploy-'+row['release']
                    and re.fullmatch(r'deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release',key))
            def sealed(name):
                path = state/name
                trusted(path)
                require(stat.S_IMODE(path.stat().st_mode)==0o400)
                return owner.read_state(path)
            bound, data = sealed('direct-binding-'+key+'.json')
            source, _ = sealed('direct-source-'+key+'-REMOTE_CHECKPOINT_VERIFIED.json')
            prior = bound['prior']['release']
            if day_catalog:
                drained, _ = sealed('direct-source-'+key+'-SERVICES_DRAINED.json')
                require('checkpoint' not in drained and source==dict(drained,checkpoint=row['checksum'])
                        and re.fullmatch('[a-f0-9]{64}',source['source']['ledgerSha256'])
                        and 'accountingRowsSha256' not in source['source']
                        and prior['heldBuyerSms']==observed['heldBuyerSms'])
            if current_catalog or day_catalog:
                catalog = ('d1a3acc81eb383cfee766828322105fbe403368a' if day_catalog else
                           'ab89bf10b24e3a022abaad25ebf724362f571bc2')
                migration = ('20261227090000_attendance_day_completion' if day_catalog else
                             '20261223080000_attendance_reader_diagnostics')
                require(source['format']=='sabalan-direct-epoch/v1'
                        and bound['catalog']==catalog
                        and source['source']['migrationName']==migration
                        and re.fullmatch('[a-f0-9]{64}',row['catalogReceipt'])
                        and source['source']['directCatalogReceiptSha256']==row['catalogReceipt']
                        and prior['heldBuyerSms']==dict(count=3,sha256='dbf73f1acea56690f10370ae6c2bbbe0c3b070d910ab4dae5b6665a0f3ce6291'))
            require(bound['format']=='sabalan-direct-binding/v1' and bound['operation']==key
                    and bound['target']==row['target'] and prior['operation']==release['operation']
                    and prior['commit']==release['commit'] and prior['system']==release['system']
                    and bound['arm']==pin_digest(bound['prior'])
                    and source['binding']==hashlib.sha256(data).hexdigest()
                    and source['source']==bound['source'] and source['operation']==key
                    and source['checkpoint']==row['checksum'] and source['target']==row['target']
                    and source['source']['database']==before==dict(after,oid=prior['oid']))
        else:
            require(before == dict(after, oid='2026081' if row == rows[-1] else '3535302' if row == rows[-2] else '3604226'))
            require(release['operation'] == 'deploy-20261220T122714Z-95d9eebdbf44f607-release'
                    and release['commit'] == '7178a06c8110b85ffebbff21f2bc7f311a344405'
                    and row['target'] == 'b3a29e1f2b24c0119cf0275d1064ea3ec21e9a62'
                    and re.fullmatch('deploy-[a-zA-Z0-9_-]{1,43}',row['id'])
                    and row['id'] == 'deploy-' + row['release'] and row['finalized'] is True)
        prefix = 'native-rollback-' + row['id']
        def archived(suffix):
            file = state / (prefix + suffix)
            trusted(file)
            require(stat.S_IMODE(file.stat().st_mode) == 0o400)
            return owner.read_state(file)[0]
        intent = archived('-intent.json')
        result = archived('-complete.json')
        require(intent['before'] == before == row['source'] and intent['after'] == after
                and before['oid'] != after['oid'] and after['systemIdentifier'] == before['systemIdentifier']
                and intent['operation'] == row['id'] and intent['checksum'] == row['checksum']
                and re.fullmatch('[a-f0-9]{64}', result['promotedSha256'])
                and result == dict(intent, promotedSha256=result['promotedSha256'],
                    originalPin=file_digest(state/(prefix+'-original-pin.json')),
                    originalEnrollment=file_digest(state/(prefix+'-original-enrollment.json')),
                    restoredPin=pin, restoredEnrollment=enrollment))
        if direct:
            require(result['originalEnrollment']==bound['enrollment']==prior['native']['enrollmentSha256'])
            return key
        if row == rows[-2]:
            require(after['oid'] == '3604226' and enrollment == 'fc742f199c369dd60efad167f7023fd974c36b06dac1cc1a8c334918af94db0b'
                    and pin == '658bdb9ae1ad288d37ceb76dbdf5586c14a28ce3573c4f6facbe918640397378')
        if row == rows[-1]:
            require(after['oid'] == '3535302'
                    and enrollment == '0d0eb3cf7b6af490a4b853aa5cdf00bc4eb725fd71588baf95df154f9dc6adca'
                    and pin == '69c69a1e1bb2f971251fdb8b438c16b50d9eb0c870860f1934411177619e3b5d'
                    and result['originalEnrollment'] == '246a54b5c27e52a5777f4b6c854daaa788b4c1106708132b0718d8ab34bf8b73')
        pin, enrollment, after = result['originalPin'], result['originalEnrollment'], before
    return rows[0]['id']



def verify_rollback_report(row, report, commit):
    require(report['format'] == 'sabalan-deployment-report' and report['version'] == 2
            and report['mode'] == 'ROLLBACK' and report['applicationTopology'] == 'erp-only'
            and report['deploymentId'] == row['id'] and report['releaseId'] == row['release']
            and report['targetCommit'] == commit and re.fullmatch('[a-f0-9]{64}', row['checksum']))
    required = REQUIRED_GATES - {'migration-history','contract-financial-evidence','shipment-statement-runtime-state'}
    gates = report['gates']
    require(len(gates) == len(required) and {g['name'] for g in gates} == required
            and all(g['passed'] is True for g in gates))
    checkpoint, = [g['details'] for g in gates if g['name'] == 'checkpoint-manifest']
    require(checkpoint['checksum'] == row['checksum'] and checkpoint['releaseId'] == row['release']
            and checkpoint['remoteReadBack'] is True)


PAIR_ACTIONS = ('intent', 'start-worker-once', 'bind-start-api-once', 'pair-observed')


def verify_pair_chain(deployment, records, prior, terminal):
    # The terminal digest is the independently verified, countersampled
    # historical receipt. A self-supplied public key is not a trust anchor.
    require(len(records) == len(PAIR_ACTIONS))
    for action, raw in zip(PAIR_ACTIONS, records):
        statement = json.loads(raw)['statement']
        require(statement['deploymentId'] == deployment and statement['action'] == action
                and statement['prior'] == prior)
        prior = hashlib.sha256(raw).hexdigest()
    require(prior == terminal)


def verify_pair_return(directory):
    deployment = 'deploy-20261231T050600Z-d139480a77c299a1-release'
    require(file_digest(directory / (deployment + '.journal.jsonl')) ==
            '0a222e4aac4279000989e6c0cf77bcda2ff071a4122f111fea3207bfcad5bce4')
    require(file_digest(directory / (deployment + '.previous.json')) ==
            '2fa8a1d196a840e974271b1b753fabf5eb958df8d4f10f46059fef17f1b561f4')
    drain = file_digest(directory / ('biometric-reader-drain-' + deployment + '.json'))
    records = []
    for action in PAIR_ACTIONS:
        path = directory / ('incident-pair-' + deployment) / (action + '.signed')
        trusted(path)
        require(0 < path.stat().st_size <= 65536)
        records.append(path.read_bytes())
    verify_pair_chain(deployment, records, drain,
                      'e146595c1c5d73c4b8d89b6ed95d55d29bc2b7bf174e8605324ad8cfc1a1253e')


def _verify_frontend_pair_return(directory, deployment, *, journal, report, front, permit,
                                 blue, green, worker, api, terminal):
    folder = directory / ('incident-pair-' + deployment)
    for path, expected in (
            (directory / (deployment + '.journal.jsonl'), journal),
            (directory / (deployment + ('.rollback.json' if deployment == 'deploy-20270101T190524Z-6436688f369b331a-release' else '.previous.json')), report),
            (directory / ('frontend-drain-' + deployment + '.json'), front),
            (folder / 'frontends.consumed', permit),
            (folder / 'frontend.ack', blue),
            (folder / 'frontend-green.ack', green),
            (folder / 'worker.ack', worker),
            (folder / 'api.ack', api)):
        require(file_digest(path) == expected)
    prior = file_digest(directory / ('biometric-reader-drain-' + deployment + '.json'))
    records = []
    for action in PAIR_ACTIONS:
        path = folder / (action + '.signed')
        trusted(path)
        require(0 < path.stat().st_size <= 65536)
        records.append(path.read_bytes())
    verify_pair_chain(deployment, records, prior,
                      terminal)


def verify_frontend_pair_return(directory):
    _verify_frontend_pair_return(directory, 'deploy-20261231T143120Z-97df0e26fe8a89d4-release',
        journal='df2e9b053ae2424cc476b29545885e370a418dba2cc0bbd26ceac8e8d6b3b30d',
        report='76d668f0419578aa6752db1fee2028ef788aa3af096a68651fd61ac7cf59a347',
        front='ef3f0d45ace61d06d38a5ee53abcd9dd0051f628208ab6e511d0eba686697e66',
        permit='128534c1bf069d0e0a570fff9580dc2dee75ce25823a9db68e75232abfed58ac',
        blue='c49886a81ba7777cad4fa75afb2ec264904b8d1422069ec8d0090acf089803e6',
        green='6997f68bfa91b524fd82ad8f7980d7e071450672282b573884d0b0cb7ddb3200',
        worker='8e70d6733e8fb854ff3dac13937d9976a58db11a8ce22c506a1c0cea7b1e1462',
        api='e8861de2183b2088e611a4dcb8ce68ee9cd77bbbf4f0d97d2baac140a9797f0c',
        terminal='56c4ec1c719c83e81c8329ade3641ff845a9c9d65a2e9d952e92d54285cca3ca')
    _verify_frontend_pair_return(directory, 'deploy-20261231T154110Z-1142f1e51ce511e9-release',
        journal='227133c716de03225173404f8b782ca6da6e3b03b4d281adc4f656dac3465630',
        report='3dbdfcd619c906b05955d2211e9e21fba61a63df31dd2156abb5c4c83844bf80',
        front='cb73b4d6e22fab687f8980d2e5fc388d3f98c0ff2e0d60ce6e17219be2953a23',
        permit='2d4752f4286d47ba95ea6840b2af4dc0f8882bb644e09069f26408831869556c',
        blue='3fc480702b577a72c9e23b0aa7e2ae4b3e758bc283bdfdfe254bef62ecbf5e51',
        green='9531b9e01ec09535c89f5b75f1cc4ffb609c466e8df4c0beddb697bc9964407a',
        worker='1fb83bf4232e89f40f1b70be7705b2a191fd8d76561f1e12594a8e5cacc8968b',
        api='6dbc5d1118919e7a9e6df19e599a1ada4191f3d62e99b2b96f6c8f09db12ca1c',
        terminal='420cd92efa62e93635da083dfc465a0990745073214bdadb78a2fb535ebc597c')
    _verify_frontend_pair_return(directory, 'deploy-20270101T081452Z-191cda32c41d2dc5-release',
        journal='ca17ce69e3f62eb1c075451128bf008757096b6f8560543459f4a8afd66a8e6e',
        report='616b16d277a95112db266462a015672cca62fcfe8e5b06066ec05c69e008d6d7',
        front='2fed17d760a712a42ddbb99770bbb62e6864e07ad2d801556d393ecc89fa78f3',
        permit='e4f3b0b7112cc249dd4c05888ffd63f3b0d58a299aa007586e1558ed77036930',
        blue='9297382d7302a277d1416b7679bd9785010f3d44e0fb913f53cc8d982d5b6f7b',
        green='5348f30cefd046a6e790e5c40299d13ebd6db36cb7eb1645d62881e963e17fc2',
        worker='6045e98f7bbc19a120a9cdf0eda4bbdc55c7beb7e1191cb5abd23643947b108c',
        api='4df7f385751336e6feca891842323ab194287d14ae1ec1f9941024c40b274683',
        terminal='ec4cd8cd05efd520878235056aff4a4716fbc1cf641127ac62654be8c5f8f11c')
    _verify_frontend_pair_return(directory, 'deploy-20270101T101925Z-514d71217cdc32e3-release',
        journal='5e2b280f3a87a939a589c7a8983f2c2574c03feb42af18f498b63183cf854af4',
        report='a9f42e38a538f23e6fe01596638b6c97a73551d80723d69e9ad620ee2a14c398',
        front='1b0e52a5722420bb8ae1310141b9790c9cd524fd62a9de65408e66a30ff2652b',
        permit='2f874f545a02e5a2de832249ddeb4ee55d338099140569318f613a67892591c0',
        blue='a2b07eca194c8ae45f0616242d212c371956da3a2293ec14512936288f94c630',
        green='1ea00bf24a28b6f831a4a4172041c43646cf050dc3415002231cf24b6e707fb3',
        worker='6b641cec1e554ec386b7104ab107685955b8acb8cf3d743e36e218a9e0116cb2',
        api='588b903a898ba36eb1ea286df45e190796685e8f51d594f4e26f6ffcb837501f',
        terminal='38998f8722934d3a3fb27cc3ebf8dc0ae780254d6309803dede508062f7b9520')
    _verify_frontend_pair_return(directory, 'deploy-20270101T171333Z-6fde8136fa61a280-release',
        journal='5faedf2fdf388380e6132cf45117de9429ae32fa4246524476512eac13b39488',
        report='dc4ff6805fdab77b00ab67caaa20d6218828f3239d26d436d839684bb7e79baf',
        front='36d057f33fc3937ecf745149d4218280f6ab43ce884bd606bb0971860b31133f',
        permit='f54d5a3006f46d222633a1c76a84a1ecaccb763e656cee86db9a42fe7e9af768',
        blue='55d7c058f92d0595c00f715193230d9f0920f5cde6544fbbc87b0e96c04fa49f',
        green='dc859a47ca21c066a75e96411d137f8cd277ba15c7e1e095ff966165378fb325',
        worker='d95f51604c22018ac8b014303d265c8c82897b70b0d875db51605a6d7c9274e0',
        api='710f3564599ce82d934b3019e41e21bf3e38c392f9c64ff8a4424c2a9d54017b',
        terminal='cfacf9adf76edb77fcd11f7299c3414716b6c9ee2522b569b2bff22a75da8394')
    _verify_frontend_pair_return(directory, 'deploy-20270101T190524Z-6436688f369b331a-release',
        journal='82a81800bb96b5e01c532d25082a906e9c7f65fea68ab89f0d1b51de0c011a7e',
        report='6772aaf969c693ba07c682b6f2856e7fc676314a1b872451a8c41cf2f8f7914f',
        front='ea4ee1c6a29fce1c42f31721e9ede9240c15c7c8ba01caab967c48448c66f02e',
        permit='39edb13d563554df91e4eac2230a58fc57a588fd26e33a2a9c95381800a4b1ad',
        blue='c26f3059ecd1f88c44fb870f2857582b984dd0f9e15e1481cf5cf0230f3f53b1',
        green='f1f2cee6944129224e459d88d36170b219710f2f9ab7f02f8f83f1ab95aa492b',
        worker='34e6490dbb4c6c7e18460aad9e93d721c5d6d52b32b90b9e06190e31b491da26',
        api='50e4dd2f4b31387ed3e4045aac300f7d64badbf827b3b8755a28055b44afd774',
        terminal='32883716b2fd7964e43e01232d075fe08549b9a8ed77f81718aa590e66c78382')


def verify_unactivated_abort(directory):
    # This terminal decision certifies only the aborted request, never a restart.
    deployment = 'deploy-20261231T164908Z-0fd87ae287ecd8e9-release'
    folder = directory / ('incident-unactivated-' + deployment)
    require(file_digest(folder / 'decision.json') == '6e63b12c9bb513bc2a75c4a1b75f18d1185232247f557113673ccbd5e01d762b')
    require(file_digest(folder / 'advisory.original') == '2a2eb3c1bb9a90ebbe7acfd3c1857e7d14b45c8d9ca2de131e81a7130a7dcb9b')
    require(file_digest(directory / (deployment + '.journal.jsonl')) ==
            'd6d6131fbc01cc4d07a717289fac0a193d62c93159bbc64bb4b964c72249f841')


def verify_drained_incident():
    # An aborted pre-checkpoint drain never supplies release or checkpoint identity.
    # Require the immutable incident and original independent gates together.
    root = Path('/opt/sabalanerp')
    op = 'deploy-20261228T162037Z-bcf61cc203c50a05-release'
    reports = root / 'reports/deploy'
    audit = Path('/var/lib/sabalan-blue-green') / ('incident-' + op) / 'attempt-614f20b14c55'
    for file, digest in (
        (audit / 'verified.json', '1dcb2a4874a45dbd5e52036f44ceb1d6da55ce26f2bd0b1aa280d7147bc7afaa'),
        (audit / 'released-marker.json', 'f64d50f685e41db341adf4ac50641fcc8abb353b3fbc231d389397ded9b3ddf9'),
        (reports / (op + '.journal.jsonl'), 'c822f86c37c12c053af87502d69f8ab459ebcd2aa02de922994bef8f5ab004ad'),
        (reports / (op + '.previous.json'), '1d49ca4a76a7d4dacd8b2dd15707774abaa5fb9cec08cbc7cbd974d394476ba6'),
        (root / '.deploy-state' / ('legacy-backend-drain-' + op + '.signal-result.json'),
         '65a2b7badf7c5a0f52a0d02898bb7b71f8e4ad27487b310d54068ffa978f5f2e')):
        trusted(file)
        require(file_digest(file) == digest)


def verify_database(release, observed, interrupted):
    report = observed.get('report')
    require(isinstance(report, dict) and report.get('format') == 'sabalan-deployment-report'
            and report.get('version') == 2 and report.get('mode') == 'RELEASE'
            and report.get('applicationTopology') == 'erp-only')
    gates = report.get('gates')
    require(isinstance(gates, list) and len(gates) == len(REQUIRED_GATES)
            and all(isinstance(g, dict) and g.get('passed') is True and isinstance(g.get('name'), str)
                    for g in gates) and {g['name'] for g in gates} == REQUIRED_GATES)
    require(all(observed[k] == release[k] for k in ('commit', 'release', 'system', 'oid', 'operation'))
            and observed['idle'] is True and observed['deliveriesClear'] is True
            and (not interrupted or observed['quiet'] is True))
    if observed['heldBuyerSms'] is not None:
        validate_held_sms(observed['heldBuyerSms'])


def verified_sms_return_evidence(identity, operation, session):
    """Forward the native checkpoint binding without supplying a custodian."""
    import erp_sms_return
    require(Path(erp_sms_return.__file__).resolve(strict=True)
            == Path(__file__).resolve(strict=True).with_name('erp_sms_return.py'))
    return erp_sms_return.verified_sms_return_evidence(identity, operation, session)


def validate_held_sms(held):
    require(isinstance(held, dict) and set(held) == {'count', 'sha256'}
            and type(held['count']) is int and held['count'] > 0
            and isinstance(held['sha256'], str) and re.fullmatch('[a-f0-9]{64}', held['sha256']))


def buyer_sms_review(release, image, held):
    return dict(release, backendImage=image, heldBuyerSms=held)


def verify_buyer_sms_review(review, raw):
    if review is None:
        require(raw is None)
        return None
    require(raw == owner.encode(dict(review, format='sabalan-buyer-sms-hold/v1',
                                     unknownExcludedFromWorkerAndDirectSend=True,
                                     preserveForReconciliation=True)))
    return hashlib.sha256(raw).hexdigest()


NATIVE_OVERLAYS = ('docker-compose.native-postgres.yml', 'docker-compose.host-ingress.yml')
NATIVE_COMPOSE = ','.join(['/opt/sabalanerp/docker-compose.prod.yml',
                           *('/etc/sabalan-runtime/' + name for name in NATIVE_OVERLAYS)])
PG_SOCKET = '/run/sabalan-postgres'
EDGE_SOCKET = '/run/sabalan-ingress'


ROTATING_EDGE = 'sabalan-erp-edge-recovery/v2'
BROWSER_SERVICES = {'frontend', 'frontend-green', 'frontend-staging'}


def rotating(edge):
    return bool(edge and edge['format'] == ROTATING_EDGE)


def preview_carrier(name, labels, edge):
    return edge and (name == 'frontend-green' or rotating(edge) and
                     (name == 'frontend-staging' or name == 'frontend' and 'io.sabalan.erp-preview.owner' in labels))


def is_api(name):
    return bool(re.fullmatch('backend-api-[a-f0-9]{48}', name))


def api_grants(pin):
    worker = pin['activeSha256']
    require(re.fullmatch('[a-f0-9]{64}', worker))
    grants = []
    for service, row in pin['fleet'].items():
        if not is_api(service):
            continue
        slot = row['slot']
        require(re.fullmatch('[a-f0-9]{64}', slot) and service == 'backend-api-' + slot[:48])
        file = Path('/var/lib/sabalan-blue-green/api-grants') / slot / (worker + '.json')
        grants.append((file, dict(format='sabalan-api-rebind/v1', workerSha256=worker,
                                  service=service, container=row['container'], image=row['image'])))
    return grants


def identities(fleet, interrupted, *, native=False, edge=None, rebinding=False, deferred=None):
    result = {}
    transport = transport_reader()
    for item in fleet:
        labels = item['Config']['Labels']
        name = labels['com.docker.compose.service']
        require(labels['com.docker.compose.project'] == 'sabalanerp' and name not in result
                and re.fullmatch('[a-f0-9]{64}', item['Id'])
                and re.fullmatch('sha256:[a-f0-9]{64}', item['Image'])
                and item['State']['Status'] == 'running')
        api = rotating(edge) and is_api(name)
        # Return, interrupted recovery and API rebind can defer health only.
        if name == 'backend' or api:
            transport.verify_serving_sms_isolation(item)
        if not ((interrupted and name == 'backend') or (api and (interrupted or rebinding))):
            if item['State']['Health']['Status'] != 'healthy':
                # Only the native publication witness may excuse a failed
                # source. Every other role must pass its normal health check.
                require(deferred is not None and rotating(edge) and (api or name in BROWSER_SERVICES))
                deferred.add(name)
        if native:
            config, network = item['HostConfig'], item['NetworkSettings']
            compose = NATIVE_COMPOSE
            networks = {'sabalanerp_app_network'}
            if edge and name in ('nginx', 'erp-release-edge'):
                revision = edge.get('mounted', edge['operations']) if name == 'erp-release-edge' else edge['operations']
                if name == 'erp-release-edge' and restored_edge(edge):
                    revision = RECOVERY_EDGE
                base = '/var/lib/sabalan-blue-green/' + revision + '/deploy/'
                compose += ',' + base + 'docker-compose.erp-blue-green-edge.yml,' + base + 'docker-compose.erp-native-edge.yml'
                networks.add('sabalanerp_erp_edge_ingress')
            if api:
                build = labels['io.sabalan.browser.build-id']
                require(re.fullmatch('[a-z][a-z0-9_-]{7,95}', build))
                slot = hashlib.sha256(build.encode('ascii')).hexdigest()
                require(name == 'backend-api-' + slot[:48])
            elif preview_carrier(name, labels, edge):
                require(config['ReadonlyRootfs'] and config['Memory'] == 768 * 1024 ** 2
                        and all(m['Type'] == 'tmpfs' for m in item['Mounts']))
            else:
                require(labels['com.docker.compose.project.config_files'] == compose)
            require(config['NetworkMode'] in networks
                    and set(network['Networks']) == networks
                    and not config['PortBindings'] and config['PublishAllPorts'] is False
                    and config['Privileged'] is False
                    and all(value is None for value in network['Ports'].values()))
        result[name] = dict(container=item['Id'], image=item['Image'])
        if api:
            result[name]['slot'] = slot
    expected = {'backend', 'frontend', 'nginx'}
    if edge:
        require(native)
        expected.add('erp-release-edge')
        if rotating(edge):
            # The pinned Node witness requires the exact published set plus at most one enrolled preview.
            carriers = BROWSER_SERVICES.intersection(result)
            require(carriers)
            expected.discard('frontend')
            expected.update(carriers)
            apis = {name for name in result if is_api(name)}
            require(len(apis) <= len(carriers))
            expected.update(apis)
        elif 'frontend-green' in result:
            expected.add('frontend-green')
    if not native:
        expected.add('postgres')
    require(set(result) == expected)
    return result


def native_pin(release, enrollment, live, postgres):
    require(enrollment == owner.encode(live)
            and postgres['auth'] == 'scram' and postgres['peerRole'] == postgres['operator']
            and postgres['database'] == 'sabalanerp' and postgres['unit'] == 'sabalan-postgres.service'
            and postgres['systemIdentifier'] == release['system'] and postgres['databaseOid'] == release['oid'])
    # MainPID is checked by the observer on every sample but changes across host boots.
    return dict(enrollmentSha256=hashlib.sha256(enrollment).hexdigest(),
                postgres={key: value for key, value in postgres.items() if key != 'pid'})


def verify_retirement(receipt, observed, modified):
    require(receipt['format'] == 'sabalan-retired-inquiry-archive/v1'
            and re.fullmatch(r'deploy-[a-zA-Z0-9._-]{1,120}', receipt['deploymentId'])
            and all(re.fullmatch('[a-f0-9]{64}', receipt[key]) for key in
                    ('archiveSha256', 'rollbackCheckpointSha256', 'plaintextSqliteSha256'))
            and type(receipt['remoteFingerprint']['size']) is int and receipt['remoteFingerprint']['size'] > 0
            and type(receipt['remoteFingerprint']['mtimeMs']) in (int, float)
            and observed['deploymentId'] == receipt['deploymentId']
            and observed['archiveSha256'] == receipt['archiveSha256']
            and observed['checksum'] == receipt['rollbackCheckpointSha256']
            and 0 < modified <= observed['completed'])


def retirement_pin(directory, database):
    marker = directory / 'inquiry-stopped'
    info = marker.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
            and info.st_size == 0 and not info.st_mode & 0o022)
    receipt, raw = owner.read_state(directory / 'inquiry-retirement.json')
    verify_retirement(receipt, database['retirement'], info.st_mtime_ns)
    require(any(gate['name'] == 'retired-inquiry-ingress' and gate['details']['status'] == 410
                for gate in database['report']['gates']))
    return dict(receiptSha256=hashlib.sha256(raw).hexdigest(), device=info.st_dev, inode=info.st_ino,
                modifiedNs=info.st_mtime_ns, changedNs=info.st_ctime_ns)


def require_normal(names, state):
    require(state['mode'] == 'NORMAL' and 'operationId' not in state and not any(
        name.startswith(('deployment-maintenance', '.state-', 'pending-restore', 'restart-inquiry',
                         'inquiry-stopped', 'online', 'deployment-online', 'continuous-wal'))
        for name in names))
    require(datetime.fromisoformat(state['updatedAt'].replace('Z', '+00:00')).tzinfo is not None)


SQL = """SELECT json_build_object(
 'system', (SELECT system_identifier::text FROM pg_control_system()),
 'oid', (SELECT oid::text FROM pg_database WHERE datname=current_database()),
 'operation', id, 'commit', "targetCommit", 'release', "releaseId",
 'rollbacks', (SELECT json_agg(json_build_object('id',r.id,'release',r."releaseId",
   'catalogReceipt',r."checkpointJson"->>'directCatalogReceiptSha256',
   'target',r."targetCommit",'source',r."checkpointJson"->'sourceDatabase',
   'finalized', EXISTS(SELECT FROM public.recovery_operations x WHERE x.id='rollback-'||r.id
          AND x.source='RESTORED' AND x.status='COMPLETED'
          AND x."encryptedSha256"=r."checkpointJson"->>'checksum'),
   'checksum',r."checkpointJson"->>'checksum')) FROM public.deployment_operations r
   WHERE r.phase='ROLLED_BACK' AND r."startedAt">current_deployment."completedAt"),
 'idle', phase='COMPLETED' AND "completedAt" IS NOT NULL AND NOT pg_is_in_recovery()
   AND current_setting('track_activities')='on'
   AND NOT EXISTS (SELECT FROM public.deployment_operations WHERE "activeKey" IS NOT NULL)
   AND NOT EXISTS (SELECT FROM public._prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL)
   AND NOT EXISTS (SELECT FROM public.recovery_operations WHERE status IN ('CREATING','VALIDATING','RESTORING'))
   AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
   AND NOT EXISTS (SELECT FROM pg_locks WHERE locktype='advisory' AND classid=0 AND objid=741936425)
   AND "reportJson"->>'mode'='RELEASE' AND "reportJson"->>'applicationTopology'='erp-only'
   AND "reportJson"->>'deploymentId'=id AND "reportJson"->>'releaseId'="releaseId"
   AND "reportJson"->>'targetCommit'="targetCommit",
 'report', json_build_object('format',"reportJson"->'format','version',"reportJson"->'version',
   'mode',"reportJson"->'mode','applicationTopology',"reportJson"->'applicationTopology',
   'gates',"reportJson"->'gates'),
 'retirement', (SELECT json_build_object('deploymentId', r.id, 'checksum', r."checkpointJson"->>'checksum',
     'archiveSha256', g->'details'->>'archiveSha256',
     'completed', (extract(epoch from r."completedAt") * 1000000000)::bigint)
   FROM jsonb_array_elements(current_deployment."reportJson"->'gates') g
   JOIN public.deployment_operations r ON r.id = g->'details'->>'retirementDeploymentId'
   WHERE g->>'name'='retired-inquiry-archive' AND r.phase='COMPLETED'
     AND r."checkpointJson"->>'deploymentId'=r.id AND r."checkpointJson"->>'releaseId'=r."releaseId"
     AND r."checkpointJson" @> '{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}'::jsonb
     AND r."reportJson"->>'applicationTopology'='erp-only' AND r."reportJson"->>'deploymentId'=r.id
     AND EXISTS (SELECT FROM jsonb_array_elements(r."reportJson"->'gates') original
       WHERE original->>'name'='retired-inquiry-archive' AND original->'passed'='true'::jsonb
         AND original->'details'=g->'details')),
 'quiet', NOT EXISTS (SELECT FROM pg_stat_activity WHERE pid<>pg_backend_pid()
   AND (backend_type='client backend' OR application_name LIKE 'sabalan-rt-%')),
 'heldBuyerSms', (SELECT CASE
     WHEN count(*)=0 THEN NULL
     WHEN bool_and((i."physicalExitId" IS NOT NULL AND i."manualOutageExitId" IS NULL
       AND i."sessionId" IS NOT NULL AND i."attemptCount">0
       AND i."sentAt" IS NULL AND i."providerMessageId" IS NULL
       AND i."unknownAt"<current_deployment."startedAt"
       AND a."createdAt"<current_deployment."startedAt"
       AND NOT EXISTS (SELECT FROM public.sales_invoice_buyer_confirmations c
                       WHERE c."initialSmsIntentId"=i.id)) IS TRUE)
     THEN jsonb_build_object('count',count(*),'sha256',
       encode(sha256(convert_to(jsonb_agg(jsonb_build_array(to_jsonb(i),to_jsonb(a))
         ORDER BY i.id COLLATE "C")::text,'UTF8')),'hex'))
     ELSE 'false'::jsonb END
   FROM public.dispatch_buyer_sms_intents i
   LEFT JOIN public.dispatch_confirmation_alerts a ON a.id=(
     SELECT alert.id FROM public.dispatch_confirmation_alerts alert
     WHERE alert."sessionId"=i."sessionId" AND alert."alertType"='BUYER_EXIT_SMS_UNKNOWN'
       AND alert.payload->>'smsIntentId'=i.id)
   WHERE i.status='UNKNOWN'),
 'deliveriesClear',
   NOT EXISTS (SELECT FROM public.notification_outbox WHERE status IN ('PROCESSING','UNKNOWN'))
   AND NOT EXISTS (SELECT FROM public.dispatch_delivery_code_deliveries WHERE status IN ('SENDING','UNKNOWN'))
   AND NOT EXISTS (SELECT FROM public.dispatch_buyer_sms_intents WHERE status='SENDING')
   AND NOT EXISTS (SELECT FROM public.contract_cancellation_notices WHERE status IN ('SENDING','UNKNOWN'))
   AND NOT EXISTS (SELECT FROM public.accounting_tax_outbox_messages WHERE status IN ('PROCESSING','UNKNOWN'))
   AND NOT EXISTS (SELECT FROM public.hr_candidate_sms_attempts
       WHERE "providerDeliveryState"='UNKNOWN' OR ("providerDeliveryState"='PENDING' AND "dispatchStartedAt" IS NOT NULL))
 ) FROM public.deployment_operations current_deployment
 -- Never adopt a failed operation's identity. A same-build rollback also
 -- requires the independent terminal gate report checked by the observer.
 WHERE phase='COMPLETED' AND NOT EXISTS (
   SELECT FROM public.deployment_operations later
   WHERE later.id<>current_deployment.id AND later."startedAt">=current_deployment."startedAt"
   AND (later.phase IN ('ABORTED','ROLLED_BACK') AND later."activeKey" IS NULL AND later."completedAt" IS NOT NULL
        AND later."startedAt">current_deployment."completedAt"
        AND (later."targetCommit"=current_deployment."targetCommit" OR
             (current_deployment."targetCommit"='d641446529dbdae284727b0f813492dc1ef17e1b'
              AND later.phase='ROLLED_BACK' AND later."targetCommit"='c7cc8358d2a742f1d1623508d14060eabdbc0585'
              AND later."targetCommit" ~ '^[0-9a-f]{40}$'
              AND later."checkpointJson"->>'directCatalogReceiptSha256' ~ '^[0-9a-f]{64}$'
              AND NOT (later."checkpointJson" ? 'accountingRowsSha256')
              AND (SELECT count(*)=557 AND count(DISTINCT migration_name)=557
                   AND bool_and(finished_at IS NOT NULL AND checksum IS NOT NULL)
                   AND encode(sha256(convert_to(string_agg(migration_name || ':' || checksum,
                       chr(10) ORDER BY migration_name COLLATE "C"),'UTF8')),'hex')=
                       '5e56e9f6b1021e9b1e954a66bb82a0398ae4cc63b8e5e3385bd6f3bdab04057d'
                   FROM public._prisma_migrations WHERE rolled_back_at IS NULL)
              AND NOT EXISTS (SELECT FROM pg_attribute
                   WHERE attrelid='public.dispatch_delivery_receipts'::regclass
                   AND attname='paperConfirmed' AND NOT attisdropped)) OR
             (current_deployment."targetCommit"='f0957f6366df809c5e1ef52571d3385f98a383c9'
              AND later.phase='ROLLED_BACK' AND later."targetCommit"='d641446529dbdae284727b0f813492dc1ef17e1b'
              AND later."checkpointJson"->>'directCatalogReceiptSha256' ~ '^[0-9a-f]{64}$'
              AND NOT (later."checkpointJson" ? 'accountingRowsSha256')) OR
             (current_deployment."targetCommit"='b3a29e1f2b24c0119cf0275d1064ea3ec21e9a62'
              AND later.phase='ROLLED_BACK' AND later."targetCommit"='f0957f6366df809c5e1ef52571d3385f98a383c9'
              AND later."checkpointJson"->>'directCatalogReceiptSha256' ~ '^[0-9a-f]{64}$'
              AND NOT (later."checkpointJson" ? 'accountingRowsSha256')) OR
             (current_deployment.id='deploy-20261220T122714Z-95d9eebdbf44f607-release'
              AND current_deployment."targetCommit"='7178a06c8110b85ffebbff21f2bc7f311a344405'
              AND later.phase='ROLLED_BACK' AND later."targetCommit"='b3a29e1f2b24c0119cf0275d1064ea3ec21e9a62'
              AND later."checkpointJson"->>'accountingRowsSha256' ~ '^[0-9a-f]{64}$'))
        AND ((later.phase='ABORTED' AND later."reportJson" IS NULL)
             OR (later.phase='ROLLED_BACK' AND later.id='deploy-'||later."releaseId"
                 AND later."checkpointJson"->>'checksum' ~ '^[0-9a-f]{64}$'))
        AND ((later."checkpointJson"->>'deploymentId'=later.id
          AND later."checkpointJson"->>'releaseId'=later."releaseId"
          AND later."checkpointJson"->>'targetCommit'=later."targetCommit"
          AND later."checkpointJson" @> '{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}'::jsonb)
          OR (current_deployment.id='deploy-20261228T153353Z-f7aa9e9013212de8-release'
            AND current_deployment."checkpointJson"->>'checksum'='76fc19b3fce14cd03ed9f8bd745c746bcbeb9a8b1aaaa80c2c08977c6f5a57f4'
            AND current_deployment."checkpointJson" @> '{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}'::jsonb
            AND later.id='deploy-20261228T162037Z-bcf61cc203c50a05-release'
            AND later.id='deploy-'||later."releaseId"
            AND later."targetCommit"='c7cc8358d2a742f1d1623508d14060eabdbc0585'
            AND later."checkpointJson" IS NULL AND later.phase='ABORTED'
            AND later."completedAt"=timestamp '2026-12-28 16:35:40.061'
            AND later."errorCode"='EDGE_DRAIN_ABORT_VERIFIED_PREVIOUS'
            AND later."errorMessage"='Pre-mutation socket drain refused. Original containers reopened after unchanged gates. Incident attempt-614f20b14c55.'))
       ) IS NOT TRUE
   AND (current_deployment.id='deploy-20261228T175252Z-f7d5949766506ebe-release'
        AND current_deployment."targetCommit"='c7cc8358d2a742f1d1623508d14060eabdbc0585'
        AND current_deployment."checkpointJson"->>'checksum'='d625a3eaecdc108f5d1d2cd04bc0e635ea5b3b6f06f5fb9698d99117d91745a6'
        AND current_deployment."checkpointJson" @> '{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}'::jsonb
        AND later.id='deploy-'||later."releaseId"
        AND later.phase=CASE WHEN later.id='deploy-20270101T190524Z-6436688f369b331a-release' THEN 'ROLLED_BACK' ELSE 'ABORTED' END AND later."activeKey" IS NULL
        AND later."startedAt">current_deployment."completedAt"
        AND ((later."checkpointJson" IS NULL AND ((later."targetCommit"='d9eac8a0a5333587c8693afd4536f417079442a9'
          AND ((later.id='deploy-20261230T105619Z-ea704bd48011229b-release'
              AND later."startedAt"=timestamp '2026-12-30 11:04:13.489'
              AND later."heartbeatAt"=later."startedAt"
              AND later."completedAt"=timestamp '2026-12-30 11:08:55.481')
          OR (later.id='deploy-20261230T112147Z-bd4a7801ce22f0e3-release'
              AND later."startedAt"=timestamp '2026-12-30 11:29:34.641'
              AND later."heartbeatAt"=timestamp '2026-12-30 11:31:43.704'
              AND later."completedAt"=timestamp '2026-12-30 11:37:50.017')
          OR (later.id='deploy-20261230T120204Z-fc9a0a1debadac86-release'
              AND later."startedAt"=timestamp '2026-12-30 12:10:13.045'
              AND later."heartbeatAt"=timestamp '2026-12-30 12:13:43.396'
              AND later."completedAt"=timestamp '2026-12-30 12:15:40.310')
          OR (later.id='deploy-20261230T173002Z-4d902c8cf1305a41-release'
              AND later."startedAt"=timestamp '2026-12-30 17:37:55.370'
              AND later."heartbeatAt"=timestamp '2026-12-30 17:41:28.643'
              AND later."completedAt"=timestamp '2026-12-30 17:43:13.675')
          OR (later.id='deploy-20261230T175113Z-317163c9197d17b2-release'
              AND later."startedAt"=timestamp '2026-12-30 17:59:10.893'
              AND later."heartbeatAt"=timestamp '2026-12-30 18:02:43.418'
              AND later."completedAt"=timestamp '2026-12-30 18:04:43.342')
          OR (later.id='deploy-20261230T181318Z-47fa17c1b8c54ba9-release'
              AND later."startedAt"=timestamp '2026-12-30 18:21:23.835'
              AND later."heartbeatAt"=timestamp '2026-12-31 04:47:42.394'
              AND later."completedAt"=timestamp '2026-12-31 04:53:54.417')
          OR (later.id='deploy-20261231T050600Z-d139480a77c299a1-release'
              AND later."startedAt"=timestamp '2026-12-31 05:14:14.421'
              AND later."heartbeatAt"=timestamp '2026-12-31 05:33:36.468'
              AND later."completedAt"=timestamp '2026-12-31 05:39:30.847')))
          OR (later.id='deploy-20261231T143120Z-97df0e26fe8a89d4-release'
              AND later."targetCommit"='2d7e828aa4f31ae3e5ea460fe4f249852c259dbc'
              AND later."startedAt"=timestamp '2026-12-31 14:39:38.327'
              AND later."heartbeatAt"=timestamp '2026-12-31 14:59:58.600'
              AND later."completedAt"=timestamp '2026-12-31 15:01:24.712')
          OR (later.id='deploy-20261231T154110Z-1142f1e51ce511e9-release'
              AND later."targetCommit"='2d7e828aa4f31ae3e5ea460fe4f249852c259dbc'
              AND later."startedAt"=timestamp '2026-12-31 15:49:16.421'
              AND later."heartbeatAt"=timestamp '2026-12-31 16:08:02.014'
              AND later."completedAt"=timestamp '2026-12-31 16:09:28.280')
          OR (later.id='deploy-20261231T164908Z-0fd87ae287ecd8e9-release'
              AND later."targetCommit"='2d7e828aa4f31ae3e5ea460fe4f249852c259dbc'
              AND later."startedAt"=timestamp '2026-12-31 16:58:11.310'
              AND later."heartbeatAt"=timestamp '2026-12-31 16:59:10.605'
              AND later."completedAt"=timestamp '2026-12-31 17:03:43.207'
              AND later."completedAt"<later."leaseExpiresAt")
          OR (later.id='deploy-20270101T081452Z-191cda32c41d2dc5-release'
              AND later."targetCommit"='e95bb9b9fe546efff1377e3347a08686d5ea6e03'
              AND later."startedAt"=timestamp '2027-01-01 08:23:52.763'
              AND later."heartbeatAt"=timestamp '2027-01-01 08:51:26.926'
              AND later."completedAt"=timestamp '2027-01-01 08:52:53.506'
              AND later."leaseExpiresAt"=timestamp '2027-01-01 09:11:26.926'
              AND later."completedAt"<later."leaseExpiresAt")))
          OR (later.id='deploy-20270101T101925Z-514d71217cdc32e3-release'
              AND later."targetCommit"='e95bb9b9fe546efff1377e3347a08686d5ea6e03'
              AND later."startedAt"=timestamp '2027-01-01 10:28:25.865'
              AND later."heartbeatAt"=timestamp '2027-01-01 11:29:42.794'
              AND later."completedAt"=timestamp '2027-01-01 11:31:13.533'
              AND later."leaseExpiresAt"=timestamp '2027-01-01 11:49:42.794'
              AND later."completedAt"<later."leaseExpiresAt"
              AND later."checkpointJson" @> '{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}'::jsonb
              AND encode(sha256(convert_to(later."checkpointJson"::text,'UTF8')),'hex')=
                  'c230a6edcd3a8377aca9a56abd302cb31fb8d5c067de52f10c4cf7cb7a919419')
          OR (later.id='deploy-20270101T171333Z-6fde8136fa61a280-release'
              AND later."targetCommit"='e95bb9b9fe546efff1377e3347a08686d5ea6e03'
              AND later."startedAt"=timestamp '2027-01-01 17:22:59.683'
              AND later."heartbeatAt"=timestamp '2027-01-01 18:18:26.421'
              AND later."completedAt"=timestamp '2027-01-01 18:19:58.193'
              AND later."leaseExpiresAt"=timestamp '2027-01-01 18:38:26.421'
              AND later."completedAt"<later."leaseExpiresAt"
              AND later."checkpointJson" @> '{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}'::jsonb
              AND encode(sha256(convert_to(later."checkpointJson"::text,'UTF8')),'hex')=
                  'e8456cc601237b883507ed331824a3b1ea858438aedd1c4d76dbf084f7cb0831')
          OR (later.id='deploy-20270101T190524Z-6436688f369b331a-release'
              AND NOT EXISTS (SELECT FROM public.recovery_operations x WHERE x.id='rollback-'||later.id)
              AND later."targetCommit"='e95bb9b9fe546efff1377e3347a08686d5ea6e03'
              AND later."startedAt"=timestamp '2027-01-01 19:15:05.501'
              AND later."heartbeatAt"=timestamp '2027-01-01 20:18:50.177'
              AND later."completedAt"=timestamp '2027-01-01 20:26:09.329'
              AND later."leaseExpiresAt"=timestamp '2027-01-01 20:38:50.177'
              AND later."completedAt"<later."leaseExpiresAt"
              AND later."checkpointJson" @> '{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}'::jsonb
              AND encode(sha256(convert_to(later."checkpointJson"::text,'UTF8')),'hex')=
                  '11a00013f137471b515ff9497f8543c3cb6fdc5a7dbe883cd71f91c050e3597d'))
        AND later."reportJson" IS NULL
        AND later."errorCode" IS NULL AND later."errorMessage" IS NULL
        AND (SELECT count(*)=558 AND count(DISTINCT migration_name)=558
             AND bool_and(finished_at IS NOT NULL AND checksum IS NOT NULL)
             AND encode(sha256(convert_to(string_agg(migration_name || ':' || checksum,
                 chr(10) ORDER BY migration_name COLLATE "C"),'UTF8')),'hex')=
                 '10c11e96e950fe14640bbadd075ac51dfb1c261cf2bc2d4c01d74766df9b69d6'
             FROM public._prisma_migrations WHERE rolled_back_at IS NULL)
       ) IS NOT TRUE)
 ORDER BY "startedAt" DESC LIMIT 1"""


def docker(*args):
    return subprocess.run(['docker', '--host=unix:///var/run/docker.sock', *args], check=True,
                          capture_output=True, timeout=12).stdout


def verify_guardian(pid, claim):
    birth = claim['guardian']
    require(birth['bootId'] == Path('/proc/sys/kernel/random/boot_id').read_text().strip()
            and birth['pidNamespace'] == os.readlink(f'/proc/{pid}/ns/pid')
            and birth['startTicks'] == Path(f'/proc/{pid}/stat').read_text().rsplit(') ', 1)[1].split()[19])


def require_host_idle(state, reports):
    require(not {'system-recovery-backup-active.json', 'erp-blue-green', 'engine.active'}.intersection(state)
            and not {'active-deployment-session.json', 'active-deployment.jsonl'}.intersection(reports))


POSTGRES_PIN = Path('/etc/sabalan-postgres/pin.json')
INGRESS_POLICY = Path('/etc/sabalan-ingress/policy.inc')


def native_mode(enrollment, postgres, ingress):
    require((enrollment is not None) == postgres == ingress)
    return postgres


def verify_listeners(lines, descriptors):
    addresses = []
    for line in lines:
        fields = line.split()
        if fields[3] == '0A' and fields[1].split(':')[1] in ('0050', '01BB'):
            require('socket:[' + fields[9] + ']' in descriptors)
            addresses.append(fields[1])
    require(sorted(addresses) == ['00000000:0050', '00000000:01BB'])


def file_digest(path):
    trusted(path)
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify_nginx_master(binary, unit):
    properties = 'MainPID,ActiveState,SubState,FragmentPath,DropInPaths,NeedDaemonReload,UnitFileState'
    lines = systemctl('show', '--all', '--property=' + properties, 'nginx.service').splitlines()
    service = dict(line.split('=', 1) for line in lines)
    pid = int(service.pop('MainPID'))
    require(pid > 1 and service == dict(ActiveState='active', SubState='running', FragmentPath=str(unit),
                                      DropInPaths='', NeedDaemonReload='no', UnitFileState='enabled'))
    master = Path(f'/proc/{pid}')
    require((master / 'exe').samefile(binary))
    listeners = []
    for table in ('tcp', 'tcp6'):
        listeners.extend((Path('/proc/net') / table).read_text().splitlines()[1:])
    verify_listeners(listeners, {os.readlink(fd) for fd in (master / 'fd').iterdir()})
    return pid


def ingress_evidence(enrollment):
    expected = json.loads(enrollment)
    binary = Path('/usr/sbin/nginx')
    unit = Path('/usr/lib/systemd/system/nginx.service')
    verify_nginx_master(binary, unit)
    trusted(Path('/run/sabalan-policy/admitted'))
    policy = file_digest(INGRESS_POLICY)
    # Only the reviewed LF bytes of deploy/host-ingress/normal.inc can serve.
    require(policy == '8ebeea0c40ffc691094c39c1861734ba216aedd2bfe40884095a944e4f58927d')
    binary_sha = file_digest(binary)
    require(binary_sha == expected['nginxBinarySha256'])
    config = subprocess.run([str(binary), '-T'], check=True, capture_output=True, timeout=8).stdout
    require(b'# configuration file /etc/sabalan-ingress/policy.inc:' in config)
    return dict(format='sabalan-native-recovery/v1', postgresPinSha256=file_digest(POSTGRES_PIN),
                nginxBinarySha256=binary_sha, nginxUnitSha256=file_digest(unit),
                nginxConfigSha256=hashlib.sha256(config).hexdigest(), policySha256=policy)


def probe_ingress(held, interrupted=False):
    for domain, health in [('sabalanerp.com', b'200'), ('inquiry.sabalanerp.com', b'410')]:
        paths = {'/healthz': health}
        if held:
            paths['/'] = paths['/api/ready'] = b'503'
        elif not interrupted:
            paths['/api/ready'] = health
        for route in (['--resolve', domain + ':443:127.0.0.1'],
                      ['--unix-socket', EDGE_SOCKET + '/upstream.sock', '-H', 'X-Real-IP: 127.0.0.1']):
            for path, status in paths.items():
                require(subprocess.check_output(['curl', '-q', '--noproxy', '*', '-sS', '--max-time', '5',
                    *route, '-o', '/dev/null', '-w', '%{http_code}', 'https://' + domain + path]) == status)


def verify_private_sources(sources):
    for service, paths in sources.items():
        reserved = [path for path in paths if not path.startswith('/opt/sabalanerp/deploy/')]
        require(reserved == {'backend': [PG_SOCKET], 'nginx': [EDGE_SOCKET], 'frontend': []}[service])


def transport_reader():
    spec = importlib.util.spec_from_file_location('transport', Path(__file__).with_name('native_postgres_transport.py'))
    transport = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(transport)
    return transport


def verify_native_mounts(services, edge=None):
    transport_reader().verify_live_volumes(services, docker, rotating_edge=rotating(edge))
    sources = {name: [str(Path(m['Source']).resolve(strict=True)) for m in item['Mounts']
                      if m['Type'] == 'bind'] for name, item in services.items()}
    if edge:
        file = '/opt/sabalanerp/.deploy-state/erp-blue-green/configuration/erp-edge.conf.template'
        template, = [m for m in services['nginx']['Mounts'] if m['Source'] == file]
        require(template['Destination'] == '/etc/nginx/conf.d/erp-edge.conf.template'
                and template['Type'] == 'bind' and template['RW'] is False)
        sources['nginx'].remove(file)
    verify_private_sources(sources)
    for service, directory in [('backend', PG_SOCKET), ('nginx', EDGE_SOCKET)]:
        item = services[service]
        mount, = [m for m in item['Mounts'] if m['Destination'] == directory]
        require(mount['Type'] == 'bind' and mount['RW'] == (service == 'nginx')
                and mount['Source'] == directory)
        pid = item['State']['Pid']
        require(pid > 1 and Path(f'/proc/{pid}/root{directory}').samefile(directory))
    nginx = services['nginx']
    env = dict(pair.split('=', 1) for pair in nginx['Config']['Env'])
    require(env['DOMAIN'] == 'sabalanerp.com' and env['INQUIRY_DOMAIN'] == 'inquiry.sabalanerp.com'
            and env['EXPECTED_TOPOLOGY'] == 'erp-only')
    mount, = [m for m in nginx['Mounts'] if m['Destination'] == '/etc/nginx/private.sh']
    require(mount['Type'] == 'bind' and mount['RW'] is False
            and mount['Source'] == '/opt/sabalanerp/deploy/host-ingress/private.sh')
    trusted(Path(EDGE_SOCKET), True)
    upstream = Path(EDGE_SOCKET) / 'upstream.sock'
    info = upstream.lstat()
    require(stat.S_ISSOCK(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1)
    master = Path('/proc') / str(nginx['State']['Pid'])
    inode, = [line.split()[6] for line in (master / 'net/unix').read_text().splitlines()
              if line.split()[3] == '00010000' and line.split()[-1] == str(upstream)]
    require(any(os.readlink(fd) == 'socket:[' + inode + ']' for fd in (master / 'fd').iterdir()))


def preview_policy(state):
    """Only an enrolled private frontend can coexist with direct recovery."""
    policy = SCRIPTS / 'private-green.json'
    if not os.path.lexists(policy):
        return None
    trusted(policy)
    require(stat.S_IMODE(policy.stat().st_mode) == 0o400)
    value = json.loads(policy.read_bytes())
    require(set(value) == {'format', 'operations', 'observerTreeSha256', 'artifactSha256', 'servingCommit'}
            and value['format'] == 'sabalan-private-green-recovery/v1'
            and all(re.fullmatch('[a-f0-9]{40}', value[k]) for k in ('servingCommit', 'operations'))
            and all(re.fullmatch('[a-f0-9]{64}', value[k]) for k in ('observerTreeSha256', 'artifactSha256')))
    require('erp-blue-green' in state)
    return value


def private_observer_tree(root):
    trusted(root, True)
    files = {}
    for entry in sorted(root.rglob('*')):
        if entry.is_dir():
            trusted(entry, True)
        else:
            files[entry.relative_to(root).as_posix()] = file_digest(entry)
    return hashlib.sha256(owner.encode(files)).hexdigest()


def preview_identity(policy, fleet, commit):
    require(commit == policy['servingCommit'])
    directory = Path('/var/lib/sabalan-blue-green') / policy['operations']
    require(private_observer_tree(directory) == policy['observerTreeSha256'])
    baseline = dict(commit=commit, backend=fleet['backend']['image'], frontend=fleet['frontend']['image'],
                    backendId=fleet['backend']['container'], frontendId=fleet['frontend']['container'],
                    nginx=fleet['nginx']['container'])
    result = subprocess.run(['/usr/bin/node', str(directory / 'deploy/scripts/erp-private-green-recovery.mjs'),
                             json.dumps(baseline)], check=True, capture_output=True, timeout=35,
                            env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}, cwd=directory)
    observed = json.loads(result.stdout)
    require(observed['format'] == 'sabalan-erp-private-green-identity/v1'
            and observed['artifactSha256'] == policy['artifactSha256']
            and private_observer_tree(directory) == policy['observerTreeSha256'])
    return observed


RESTORED_ADOPTION = 'deploy-20261228T153353Z-f7aa9e9013212de8-release'
RESTORE_ID = 'deploy-20261228T164831Z-259d24e4a028c1e3-release'
RECOVERY_EDGE = '4455b38f32dcdc25d8286e500c09a3d73cc95d1d'
RECOVERY_TREE = 'a70a5e02f79ccb6a767b690beb61d22365252db828079e50ffbfd85158dbbfbd'


def restored_lineage():
    '''Only the witnessed same-build exchange. No inferred lineage from database names.'''
    root = Path('/opt/sabalanerp')
    state = root / '.deploy-state'
    prefix = 'native-rollback-' + RESTORE_ID
    record = state / (prefix + '-complete.json')
    require(file_digest(record) == '8322c64d85f78acd7b3ec35c294c0455ad24b67a648f06c502f401ec42dd5f7e')
    proof = json.loads(record.read_bytes())
    for file, key in [(POSTGRES_PIN, 'restoredPin'), (SCRIPTS/'native-recovery.json', 'restoredEnrollment'),
                      (state/(prefix+'-original-pin.json'), 'originalPin'),
                      (state/(prefix+'-original-enrollment.json'), 'originalEnrollment')]:
        require(file_digest(file) == proof[key])
    reports = root / 'reports/deploy'
    require(file_digest(reports/(RESTORE_ID+'.journal.jsonl')) ==
            'e7dd6165de29fe945c89b736fbbb767d9dc41da8ba2b413ae55f31fd6dfeb603')
    report = reports/(RESTORE_ID+'.rollback.json')
    require(file_digest(report) == '9efab69426e582a9e697332e1e4e0f8ad811131e6a8ae200304c0bacd3562c82')
    verify_rollback_report(dict(id=RESTORE_ID, release=RESTORE_ID[7:], checksum=proof['checksum']),
                           json.loads(report.read_bytes()), 'c7cc8358d2a742f1d1623508d14060eabdbc0585')
    incident = Path('/var/lib/sabalan-blue-green') / ('incident-' + RESTORE_ID)
    stage = incident/'DATABASE_PROMOTED-restore.json'
    require(file_digest(stage) == proof['promotedSha256'])
    cert = json.loads(stage.read_bytes())['protectedCatalogRestore']
    require(cert['source']['database'] == proof['before'] and cert['database'] == proof['after']
            and cert['operationId'] == 'rollback-'+RESTORE_ID and cert['checkpointSha256'] == proof['checksum'])
    return proof


def restored_edge(policy):
    if policy.get('format') != 'sabalan-erp-edge-recovery/v1' or not (Path('/opt/sabalanerp/.deploy-state') /
            ('native-rollback-'+RESTORE_ID+'-complete.json')).exists():
        return False
    restored_lineage()
    require(file_digest(SCRIPTS/'erp-edge.json') == 'a61a25b54a14bac44a5a781ec1778d77b61e26b25d5f96f81c3a193d75d98447')
    return True


def sms_path(state, release):
    if release['operation'] == RESTORED_ADOPTION and release['oid'] == '3854070':
        return state / ('buyer-sms-hold-' + RESTORE_ID + '.json')
    return state / ('buyer-sms-hold-' + release['operation'] + '.json')


def restored_sms(review):
    proof = restored_lineage()
    original = Path('/opt/sabalanerp/.deploy-state') / ('buyer-sms-hold-' + RESTORED_ADOPTION + '.json')
    require(file_digest(original) == 'f4822f50fe65ffde4f5fc1ee1f7223ad5a8eed77991059e1d85eed37c0008c3d')
    prior = json.loads(original.read_bytes())
    require(prior['oid'] == prior['native']['postgres']['databaseOid'] == proof['before']['oid']
            and prior['native']['enrollmentSha256'] == proof['originalEnrollment'])
    prior['native']['enrollmentSha256'] = proof['restoredEnrollment']
    prior['oid'] = prior['native']['postgres']['databaseOid'] = proof['after']['oid']
    verify_buyer_sms_review(review, owner.encode(prior))
    return prior


def edge_policy():
    file = SCRIPTS / 'erp-edge.json'
    if not os.path.lexists(file):
        return None
    trusted(file)
    require(stat.S_IMODE(file.stat().st_mode) == 0o400)
    value = json.loads(file.read_bytes())
    required = {'format', 'operations', 'observerTreeSha256', 'bootstrap', 'promote'}
    if rotating(value):
        required.update(('observer', 'observerSha256', 'qualifications'))
        if 'mounted' in value:
            required.update(('mounted','mountedSha256'))
            require(re.fullmatch('[a-f0-9]{40}', value['mounted'])
                    and re.fullmatch('[a-f0-9]{64}', value['mountedSha256']))
        require(re.fullmatch('[a-f0-9]{40}', value['observer'])
                and re.fullmatch('[a-f0-9]{64}', value['observerSha256'])
                and isinstance(value['qualifications'], dict) and len(value['qualifications']) <= 3
                and all(re.fullmatch('[a-f0-9]{40}', commit) and re.fullmatch('[a-f0-9]{64}', digest)
                        for commit, digest in value['qualifications'].items()))
    else:
        require(value['format'] == 'sabalan-erp-edge-recovery/v1')
    require(set(value) == required and re.fullmatch('[a-f0-9]{40}', value['operations'])
            and all(re.fullmatch('[a-f0-9]{64}', value[k]) for k in ('observerTreeSha256', 'bootstrap', 'promote')))
    return value


def edge_identity(policy, ids, operation, worker, interrupted, rebinding, deferred, returning):
    directory = Path('/var/lib/sabalan-blue-green') / policy['operations']
    original = directory
    mounted = directory.parent / policy.get('mounted',policy['operations'])
    digest = policy['observerTreeSha256']
    require(private_observer_tree(original) == digest)
    if restored_edge(policy):
        require(operation == RESTORED_ADOPTION and not deferred and not returning)
        directory = original.parent / RECOVERY_EDGE
        digest = RECOVERY_TREE
        require(private_observer_tree(directory) == digest)
    if mounted != original:
        require(private_observer_tree(mounted) == policy['mountedSha256'])
    request = dict(bootstrap=policy['bootstrap'], promote=policy['promote'], ids=ids, operation=operation)
    if rotating(policy):
        directory = mounted.parent / policy['observer']
        digest = policy['observerSha256']
        require(private_observer_tree(directory) == digest)
        request.update(deferred=sorted(deferred), returning=returning, edge=mounted.name, qualifications=policy['qualifications'],
                       workerSha256=worker, interrupted=interrupted, rebinding=rebinding)
    result = subprocess.run(['/usr/bin/node', str(directory / 'deploy/scripts/erp-native-recovery.mjs'),
                             json.dumps(request)], check=True, capture_output=True, timeout=40,
                            env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}, cwd=directory)
    observed = json.loads(result.stdout)
    require(set(observed) == {'bootstrap', 'promote', 'head', 'adoption'}
            and all(re.fullmatch('[a-f0-9]{64}', v) for v in observed.values())
            and all(policy[k] == observed[k] for k in ('bootstrap', 'promote'))
            and private_observer_tree(directory) == digest)
    if rotating(policy):
        require(private_observer_tree(mounted) == policy.get('mountedSha256',policy['observerTreeSha256'])
                and private_observer_tree(original) == policy['observerTreeSha256'])
        observed['policySha256'] = pin_digest(policy)
    return observed


def check_recovery_state(state, reports):
    names = set(os.listdir(state))
    policy = preview_policy(names)
    edge = edge_policy()
    require(not (policy and edge))
    if policy or edge:
        require(sys.argv[1] in ('check', 'arm', 'recover', 'resume'))
        names.remove('erp-blue-green')
    require_host_idle(names, os.listdir(reports))
    return policy


def authority_file(state, pin, pending=False):
    # Never overwrite or reinterpret a direct release's armed/pending proof.
    prefix = 'runtime-pending-' if pending else 'runtime-'
    # A paired observer revision can be armed for the very same running
    # worker. Preserve the previous immutable authority and pending namespace.
    if (pin['release']['commit'] in ('b3a29e1f2b24c0119cf0275d1064ea3ec21e9a62','f0957f6366df809c5e1ef52571d3385f98a383c9',
                                     'd641446529dbdae284727b0f813492dc1ef17e1b')
            and 'erpEdge' not in pin['release'] and 'native' in pin['release']
            and pin['release']['host']['same-release-host.py']==file_digest(Path(__file__).resolve())):
        prefix += 'direct-reader-' + pin['release']['host']['same-release-host.py'] + '-'
    if 'erpEdge' in pin['release']:
        head = pin['release']['erpEdge']['head']
        require(re.fullmatch('[a-f0-9]{64}', head))
        carriers = sorted(pin['fleet'])
        if 'policySha256' in pin['release']['erpEdge']:
            carriers = [pin['release']['erpEdge']['policySha256'], pin['fleet']]
        prefix += 'edge-' + head + '-' + hashlib.sha256(owner.encode(carriers)).hexdigest()[:16] + '-'
    if 'privateGreen' in pin['release']:
        owner_hash = pin['release']['privateGreen']['ownerSha256']
        require(re.fullmatch('[a-f0-9]{64}', owner_hash))
        prefix += 'green-' + owner_hash + '-'
    require(re.fullmatch('[a-f0-9]{64}', pin['activeSha256']))
    return state / (prefix + pin['activeSha256'] + '.json')


def collect(interrupted, *, listening, rebinding=False, returning=None):
    root = Path('/opt/sabalanerp')
    state = root / '.deploy-state'
    trusted(root / 'reports/deploy', True)
    policy = check_recovery_state(state, root / 'reports/deploy')
    ids = docker('ps', '--no-trunc', '-q', '--filter', 'label=com.docker.compose.project=sabalanerp').decode().split()
    approval = SCRIPTS / 'native-recovery.json'
    _, enrollment = owner.read_state(approval)
    native = native_mode(enrollment, os.path.lexists(POSTGRES_PIN), os.path.lexists(INGRESS_POLICY))
    if native:
        info = approval.lstat()
        require(info.st_gid == 0 and stat.S_IMODE(info.st_mode) == 0o600)
    edge = edge_policy()
    require(not (policy or edge) or native)
    require(len(ids) in (range(4, 10) if rotating(edge) else (4, 5)) if edge else len(ids) == (3 if native else 4) + int(bool(policy)))
    fleet = json.loads(docker('inspect', '--type=container', *ids))
    if policy:
        green, = [item for item in fleet if item['Config']['Labels']['com.docker.compose.service'] == 'frontend-green']
        fleet = [item for item in fleet if item is not green]
    deferred = set()
    if returning is not None:
        require(native and rotating(edge) and not interrupted and not rebinding)
    identity = identities(fleet, interrupted, native=native, edge=edge, rebinding=rebinding, deferred=deferred)
    services = {item['Config']['Labels']['com.docker.compose.service']: item for item in fleet}
    if native:
        original = 'frontend' in services and not preview_carrier('frontend', services['frontend']['Config']['Labels'], edge)
        mounted = ('backend', 'frontend', 'nginx') if original else ('backend', 'nginx')
        verify_native_mounts({k: services[k] for k in mounted}, edge)
    backend = services['backend']
    mount, = [m for m in backend['Mounts'] if m['Destination'] == '/run/sabalan-runtime']
    require(mount['Type'] == 'bind' and mount['RW'] is False
            and mount['Source'] == str(root / 'deploy/runtime-peer'))
    env = dict(pair.split('=', 1) for pair in backend['Config']['Env'])
    require(not env.get('DEPLOYMENT_LEASE_TOKEN')
            and not any(k.startswith(('LOCAL_NATIVE_', 'BACKEND_ONLINE_')) for k in env))
    require(env['NODE_ENV'] == 'production' and env['DEPLOYMENT_APPLICATION_TOPOLOGY'] == 'erp-only'
            and re.fullmatch('[0-9a-f]{40}', env['APP_COMMIT']) and env['DEPLOYMENT_RELEASE_ID']
            and not backend['HostConfig']['PidMode'] and not backend['HostConfig']['Privileged'])
    for name in (('backend',) if native and not original else ('backend', 'frontend')):
        require(services[name]['Config']['Labels']['io.sabalan.performance.source-commit'] == env['APP_COMMIT'])
    def coordination(name):
        mount, = [m for m in services[name]['Mounts'] if m['Destination'] == '/app/recovery-coordination']
        require(mount['Type'] == 'volume' and mount['RW'] == (name == 'backend'))
        return Path(mount['Source'])
    directory = coordination('backend')
    require(directory == coordination('nginx') and directory.resolve(strict=True) == directory)
    names = set(os.listdir(directory))
    require_normal(names - {'inquiry-stopped'}, owner.read_state(directory / 'state.json')[0])
    for file, fmt in [('deployment-bootstrap-native.json', 'sabalan-bootstrap-native/v1'),
                      ('deployment-file-adoption-native.json', 'sabalan-protected-file-adoption-native/v1')]:
        boundary, _ = owner.read_state(directory / file)
        if boundary is not None:
            require(boundary['format'] == fmt and boundary['phase'] == 'QUIESCENT'
                    and boundary['nativeReaped'] is True and boundary['databaseQuiet'] is True)
    claim, raw = owner.read_state(directory / 'deployment-runtime-native.json')
    if native:
        owner.verify_standalone(claim, host=PG_SOCKET)
        source, _, host = owner.database_transport(env['DATABASE_URL'], env['SABALAN_DATABASE_TRANSPORT'])
        require(host == PG_SOCKET and unquote(source.username) == claim['connection']['user'])
    else:
        require('SABALAN_DATABASE_TRANSPORT' not in env)
        owner.verify_standalone(claim)
    require(owner.encode(claim) == raw)
    release = dict(commit=env['APP_COMMIT'], release=env['DEPLOYMENT_RELEASE_ID'],
                   system=claim['clusterIdentifier'], oid=claim['initialDatabase']['oid'])
    if native:
        live = ingress_evidence(enrollment)
        require(owner.encode(live) == enrollment)
        observed = json.loads(subprocess.run(['/usr/bin/python3', '-IB', str(NATIVE_OBSERVER),
                                              'observe'], input=SQL.encode(), check=True,
                                             capture_output=True, timeout=30).stdout)
        release['native'] = native_pin(release, enrollment, live, observed['identity'])
        require(backend['HostConfig']['GroupAdd'] == [str(observed['identity']['socketGid'])])
        database = observed['observation']
        probe_ingress('runtime-recovery-closed.json' in names, interrupted or returning is not None)
    else:
        database = json.loads(docker('exec', services['postgres']['Id'], 'sh', '-ec',
            'exec psql -XqtA -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d sabalanerp -c "$1"', 'observer', SQL))
    release['operation'] = database['operation']
    if database['operation'] == 'deploy-20261228T153353Z-f7aa9e9013212de8-release':
        verify_drained_incident()
    if database['operation'] == 'deploy-20261228T175252Z-f7d5949766506ebe-release':
        # The first stopped at LEASE_ACQUIRED. The initial five traffic holds ended only after all 15 previous-release gates.
        journal = root / 'reports/deploy/deploy-20261230T105619Z-ea704bd48011229b-release.journal.jsonl'
        trusted(journal)
        require(file_digest(journal) == '9f576ff85c1ad51de9f4951c8279655dc4eda91fea31c790f4a27034618b9633')
        for suffix, digest in (
                ('.journal.jsonl', 'b4e558cfacc8ae428491991b0ee7492bb061b14c19915d9ba5fdfee0c5701212'),
                ('.previous.json', 'eb5c60b73ff8e346e2821bd4cf5d23492c4a988595d9cfcd59c9190a1ae4ed75')):
            proof = journal.parent / ('deploy-20261230T112147Z-bd4a7801ce22f0e3-release' + suffix)
            trusted(proof)
            require(file_digest(proof) == digest)
        for suffix, digest in (
                ('.journal.jsonl', 'eee9c6972f2a433f55d3fc07015414c8d4a2c2c5ac265f44728b044534ebc680'),
                ('.previous.json', '7df67fa272c80b14cf67cb16f3f8ce3ace78fcbc60121eefdb24df3604c54e64')):
            proof = journal.parent / ('deploy-20261230T120204Z-fc9a0a1debadac86-release' + suffix)
            trusted(proof)
            require(file_digest(proof) == digest)
        for suffix, digest in (
                ('.journal.jsonl', 'ddda5196fe1761ceddb36ff941a742e24ac3142783b142961b09088c4e70b38f'),
                ('.previous.json', 'd0c0d0d736695abafe793080480d237b2a6e329274f627dd4c1aeee12a7889a7')):
            proof = journal.parent / ('deploy-20261230T173002Z-4d902c8cf1305a41-release' + suffix)
            trusted(proof)
            require(file_digest(proof) == digest)
        for suffix, digest in (
                ('.journal.jsonl', 'af12ae137f32eea219028a531b5f050a5c3b60ff6ea792ceae53157311379207'),
                ('.previous.json', '0e6d32714f33fa0aaef988b938c346e78e3af042a962a8959652f91ecd2c3fe6')):
            proof = journal.parent / ('deploy-20261230T175113Z-317163c9197d17b2-release' + suffix)
            trusted(proof)
            require(file_digest(proof) == digest)
        # The preceding abort included one independently verified API return.
        incident = 'deploy-20261230T181318Z-47fa17c1b8c54ba9-release'
        for name, digest in (
                (incident + '.journal.jsonl', '8fd93f93942f6b52738c6f50ce60886e6499691159d0e9d0300c255f23b1fbdc'),
                (incident + '.previous.json', '7338dc965bf8bdb61724af0339debe1f45a02fe194af63cd2c677c49d8039c84'),
                ('biometric-reader-drain-' + incident + '.json', '794952d2570aa21e567f42bb8cd5d26a70d40d2467aeac25a74190fb5cbdb366'),
                ('incident-api-' + incident + '/start-once.signed', '4ca8e060024768729a944bc7eb56d333f4e0f11deead6f49236fd882241d40db'),
                ('incident-api-' + incident + '/return-observed.signed', 'b7042ed026ccad68bd0df52b7fd25fc211d05a707089820fc9c4f4bc3c7a35b7')):
            proof = journal.parent / name
            trusted(proof)
            require(file_digest(proof) == digest)
        verify_pair_return(journal.parent)
        verify_frontend_pair_return(journal.parent)
        verify_unactivated_abort(journal.parent)
    verify_database(release, database, interrupted)
    if release['operation'] == RESTORED_ADOPTION and release['oid'] == '3854070':
        proof = restored_lineage()
        row, = database['rollbacks']
        require(row['id'] == RESTORE_ID and row['finalized'] is True and row['source'] == proof['before']
                and row['checksum'] == proof['checksum'] and row['target'] == release['commit'])
    returned = accounting_return(release, database, state)
    for row in database['rollbacks'] or []:
        require(re.fullmatch('deploy-[a-zA-Z0-9_-]{1,43}',row['id']))
        report = root / 'reports/deploy' / (row['id'] + '.rollback.json')
        if returned and row['id'] == 'deploy-20261224T000217Z-dc37e8b390169fd8-release':
            require(file_digest(report) == '97feaf67e9204b72d3d532b77f277cb71d464e249832982909a1e833a33ce3d0'
                    and row['checksum'] == '233f2ab9a9a0c51aedc011d344d38012f3320f487cbfa0c3aa07399dc82fc8d9'
                    and file_digest(report.parent/(row['id']+'.journal.jsonl')) ==
                    'd7ede303aac5ca1e0f598d1e58059a5a6b97dc124090ebb22fad2cb8bdc6ef14')
            report = report.parent/(row['id']+'.rollback.1798073607346.json')
            require(file_digest(report) == '19d52e918334b351a04dbfa3ce7770dac272e5ca76c45ffad8dde6bd1e98482b')
        trusted(report)
        require(report.stat().st_size <= 1024 * 1024)
        verify_rollback_report(row,json.loads(report.read_bytes()),
                               row['target'])
    require(re.fullmatch(r'deploy-[a-zA-Z0-9._-]{1,120}', release['operation']))
    if returned:
        release['accountingReturn'] = returned
    held = database['heldBuyerSms']
    review = buyer_sms_review(release, identity['backend']['image'], held) if held else None
    if 'inquiry-stopped' in names:
        release['retirement'] = retirement_pin(directory, database)
    pid = backend['State']['Pid']
    require(pid > 1)
    container_root = Path(f'/proc/{pid}/root')
    peer = root / 'deploy/runtime-peer'
    mounted = container_root / 'run/sabalan-runtime'
    if listening:
        require((mounted / 'owner.sock').samefile(peer / 'owner.sock'))
    require(mounted.samefile(peer) and backend['HostConfig']['RestartPolicy']['Name'] == 'unless-stopped')
    if policy:
        evidence = preview_identity(policy, identity, release['commit'])
        require(evidence['container'] == green['Id'] and evidence['image'] == green['Image']
                and re.fullmatch('[a-f0-9]{64}', evidence['ownerSha256']))
        release['privateGreen'] = evidence
        require(preview_policy(os.listdir(state)) == policy)
    if edge:
        release['erpEdge'] = edge_identity(edge, ids, release['operation'], hashlib.sha256(raw).hexdigest(),
                                           interrupted, rebinding, deferred, returning)
        require(edge_policy() == edge)
    release['host'] = installed()
    require(hashlib.sha256((container_root / 'app/scripts/backend-runtime-owner.py').read_bytes()).hexdigest()
            == release['host']['backend-runtime-owner.py'])
    verify_fd9(directory, pid, claim)
    if not interrupted:
        verify_guardian(pid, claim)
    return dict(release=release, fleet=identity, activeSha256=hashlib.sha256(raw).hexdigest()), directory, pid, review


def report_holds(review, repeated):
    require(review is not None and review == repeated)
    print(owner.encode(review).decode(), end='')


def observe(interrupted, *, listening=True, rebinding=False, returning=None):
    pin, directory, pid, review = collect(interrupted, listening=listening, rebinding=rebinding, returning=returning)
    operation = pin['release']['operation']
    receipt = sms_path(Path('/opt/sabalanerp/.deploy-state'), pin['release'])
    if 'accountingReturn' in pin['release']:
        receipt = Path('/opt/sabalanerp/.deploy-state') / ('buyer-sms-hold-' + pin['release']['accountingReturn'] + '.json')
    _, raw = owner.read_state(receipt)
    if operation == RESTORED_ADOPTION and pin['release']['oid'] == '3854070':
        require(raw == owner.encode(restored_sms(review)))
    digest = verify_buyer_sms_review(review, raw)
    if review is not None:
        pin['release']['buyerSmsReviewSha256'] = digest
        pin['release']['heldBuyerSms'] = review['heldBuyerSms']
        print('RUNTIME_BUYER_SMS_HELD_FOR_RECONCILIATION', review['heldBuyerSms']['count'],
              file=sys.stderr, flush=True)
    return pin, directory, pid


def sync(directory):
    fd = os.open(directory, os.O_DIRECTORY | os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def verify_authority(pin, armed, hold, pending):
    require(armed is None or armed == pin)
    if hold is None or hold == dict(activeSha256=pin['activeSha256']):
        require(armed == pin)
        return pin
    require(pending is not None and pending['successor'] == pin)
    anchor = pending['predecessor']
    require(hold == dict(activeSha256=anchor['activeSha256'])
            and anchor['fleet'] == pin['fleet'] and anchor['release'] == pin['release'])
    return anchor


def propose(pin, hold, request, record):
    require(request['activeSha256'] == pin['activeSha256'] == record['previousSha256']
            and record['instanceId'] == request['successorInstanceId'])
    reply = dict(request=request, hold=hold, pinSha256=hashlib.sha256(owner.encode(pin)).hexdigest())
    active = dict(record, productionInterruptionSha256=hashlib.sha256(owner.encode(reply)).hexdigest())
    return reply, dict(pin, activeSha256=hashlib.sha256(owner.encode(active)).hexdigest())


def publish(file, value):
    # Serialized by deployment.lock. Never replace an existing, divergent proof.
    raw = owner.encode(value)
    if owner.read_state(file)[1] is None:
        temporary = file.with_name('.runtime-' + secrets.token_hex(24))
        owner.write_exclusive(temporary, raw)
        os.rename(temporary, file)
    require(owner.read_state(file)[1] == raw)
    sync(file.parent)


def verify_fd9(directory, pid, claim):
    named = (directory / 'deployment-runtime-control.lock').lstat()
    inherited = Path(f'/proc/{pid}/fd/9').stat()
    require(stat.S_ISREG(named.st_mode) and named.st_uid == 0 and named.st_nlink == 1
            and not named.st_mode & 0o022 and (named.st_dev, named.st_ino) == (inherited.st_dev, inherited.st_ino)
            and claim['lock'] == dict(device=str(named.st_dev), inode=str(named.st_ino)))
    require(any(re.fullmatch(r'lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+[0-9a-f]+:[0-9a-f]+:'
                             + str(named.st_ino) + r'\s+0\s+EOF\s*', line)
                for line in Path(f'/proc/{pid}/fdinfo/9').read_text().splitlines()))


def verify_old_namespace(directory):
    # Same Docker container with a new PID 1 and private PID namespace.
    # Require the old namespace gone even for processes that closed FD9.
    old = owner.read_state(directory / 'deployment-runtime-native.json')[0]['guardian']
    if old['bootId'] == Path('/proc/sys/kernel/random/boot_id').read_text().strip():
        for entry in Path('/proc').iterdir():
            if entry.name.isdigit():
                try:
                    require(os.readlink(entry / 'ns/pid') != old['pidNamespace'])
                except FileNotFoundError:
                    require(not entry.exists())


def stage(files):
    for target, raw in files.items():
        if target.name in os.listdir(target.parent):
            require(stat.S_ISREG(target.lstat().st_mode) and target.read_bytes() == raw)
    for target, raw in files.items():
        if not target.exists():
            with target.open('xb') as stream:
                stream.write(raw)
                stream.flush()
                os.fsync(stream.fileno())
        require(target.read_bytes() == raw)


SOCKET = 'sabalan-runtime.socket'
SERVICE = 'sabalan-runtime@.service'
UNITS = Path('/etc/systemd/system')
SCRIPTS = Path('/etc/sabalan-runtime')


def verify_units(listener, handler, active=True):
    for unit, name in [(listener, SOCKET), (handler, SERVICE)]:
        require(unit['LoadState'] == 'loaded' and unit['FragmentPath'] == (UNITS / name).as_posix()
                and unit['DropInPaths'] == '' and unit['NeedDaemonReload'] == 'no')
    if active:
        require(listener['UnitFileState'] == 'enabled' and listener['ActiveState'] == 'active'
                and listener['SubState'] == 'listening')


def pin_digest(pin):
    return hashlib.sha256(owner.encode(pin)).hexdigest()


def verify_review(pin, digest):
    require(digest == pin_digest(pin))


def readiness(pin, existing, names):
    require('runtime-recovery-closed.json' not in names and (existing is None or existing == pin))
    return 'ARMED' if existing else 'READY_UNARMED'


def trusted(path, directory=False):
    for parent in path.parents:
        info = parent.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
    info = path.lstat()
    require(info.st_uid == 0 and not info.st_mode & 0o022)
    if directory:
        require(stat.S_ISDIR(info.st_mode))
    else:
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)


def systemctl(*args):
    return subprocess.run(['/usr/bin/systemctl', *args], check=True, capture_output=True,
                          timeout=20, text=True).stdout


def units(active):
    def properties(name):
        fields = 'LoadState,FragmentPath,DropInPaths,NeedDaemonReload,ActiveState,SubState,UnitFileState'
        return dict(line.split('=', 1) for line in systemctl('show', '--all', '--property=' + fields, name).splitlines())
    verify_units(properties(SOCKET), properties('sabalan-runtime@probe.service'), active)


def installed():
    hashes = {}
    for name in (SOCKET, SERVICE, 'same-release-host.py', 'backend-runtime-owner.py', 'native_postgres.py',
                 'native_postgres_transport.py'):
        file = SCRIPTS / name
        trusted(file)
        raw = file.read_bytes()
        hashes[name] = hashlib.sha256(raw).hexdigest()
        if name in (SOCKET, SERVICE):
            trusted(UNITS / name)
            require((UNITS / name).read_bytes() == raw)
    # A staged observer can inspect a previously pinned, older host. Never
    # omit a present module or accept its absence for this observer build.
    sms_return = SCRIPTS / 'erp_sms_return.py'
    if os.path.lexists(sms_return) or hashes['same-release-host.py'] == file_digest(Path(__file__).resolve()):
        hashes[sms_return.name] = file_digest(sms_return)
    if os.path.lexists(SCRIPTS / 'native-recovery.json'):
        for name in NATIVE_OVERLAYS:
            hashes[name] = file_digest(SCRIPTS / name)
    if os.path.lexists(SCRIPTS / 'private-green.json'):
        hashes['private-green.json'] = file_digest(SCRIPTS / 'private-green.json')
    if os.path.lexists(SCRIPTS / 'erp-edge.json'):
        hashes['erp-edge.json'] = file_digest(SCRIPTS / 'erp-edge.json')
    return hashes


def verify_peer_names(names, listening):
    require(names - {'.gitignore'} == ({'owner.sock'} if listening else set()))


def install(peer):
    source = Path(__file__).parent
    files = {}
    for name in (SOCKET, SERVICE, 'same-release-host.py', 'backend-runtime-owner.py', 'native_postgres.py',
                 'native_postgres_transport.py', 'erp_sms_return.py'):
        original = (source.parent / 'systemd' if name in (SOCKET, SERVICE) else source) / name
        trusted(original)
        files[SCRIPTS / name] = original.read_bytes()
        if name in (SOCKET, SERVICE):
            files[UNITS / name] = files[SCRIPTS / name]
    trusted(UNITS, True)
    trusted(peer.parent, True)
    SCRIPTS.mkdir(mode=0o700, exist_ok=True)
    trusted(SCRIPTS, True)
    peer.mkdir(mode=0o700, exist_ok=True)
    trusted(peer, True)
    verify_peer_names(set(os.listdir(peer)), os.path.lexists(peer / 'owner.sock'))
    require(set(os.listdir(SCRIPTS)) <= {p.name for p in files})
    stage(files)
    sync(SCRIPTS)
    sync(UNITS)
    installed()
    systemctl('daemon-reload')
    units(False)
    print('INSTALLED', json.dumps(installed(), sort_keys=True))


def main():
    import fcntl
    require(os.getuid() == 0 and (
        (len(sys.argv) == 2 and sys.argv[1] in ('install', 'review-holds', 'activate', 'check', 'recover', 'resume'))
        or (len(sys.argv) == 3 and sys.argv[1] == 'arm')))
    os.umask(0o077)
    os.environ.clear()
    os.environ['PATH'] = '/usr/sbin:/usr/bin:/sbin:/bin'
    state = Path('/opt/sabalanerp/.deploy-state')
    endpoint = state.parent / 'deploy/runtime-peer/owner.sock'
    trusted(state, True)
    lock = os.open(state / 'deployment.lock', os.O_RDWR | os.O_NOFOLLOW)
    info = os.fstat(lock)
    require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
            and not info.st_mode & 0o022)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    check_recovery_state(state, state.parent / 'reports/deploy')
    if sys.argv[1] == 'install':
        return install(endpoint.parent)
    require(Path(__file__) == SCRIPTS / 'same-release-host.py')
    trusted(endpoint.parent, True)
    installed()
    if sys.argv[1] in ('activate', 'review-holds'):
        units(False)
        verify_peer_names(set(os.listdir(endpoint.parent)), False)
        require(not any(re.fullmatch(r'runtime-[a-f0-9]{64}\.json', name) for name in os.listdir(state)))
        if sys.argv[1] == 'review-holds':
            first = collect(False, listening=False)
            readiness(first[0], None, os.listdir(first[1]))
            second = collect(False, listening=False)
            require(first[:3] == second[:3])
            return report_holds(first[3], second[3])
        pin, directory, _ = observe(False, listening=False)
        readiness(pin, None, os.listdir(directory))
        systemctl('enable', '--now', SOCKET)
    units(True)
    verify_peer_names(set(os.listdir(endpoint.parent)), True)
    require(stat.S_ISSOCK(endpoint.lstat().st_mode)
            and endpoint.stat().st_uid == 0 and endpoint.stat().st_nlink == 1
            and stat.S_IMODE(endpoint.stat().st_mode) == 0o600)
    if sys.argv[1] == 'activate':
        require(observe(False)[0] == pin)
        print('LISTENING_UNARMED')
        return
    recovering = sys.argv[1] == 'recover'
    pin, directory, pid = observe(recovering, rebinding=sys.argv[1]=='resume')
    armed = authority_file(state, pin)
    marker = directory / 'runtime-recovery-closed.json'
    if sys.argv[1] in ('check', 'arm'):
        status = readiness(pin, owner.read_state(armed)[0], os.listdir(directory))
        require(observe(False) == (pin, directory, pid))
        units(True)
        if sys.argv[1] == 'arm':
            verify_review(pin, sys.argv[2])
            publish(armed, pin)
            status = 'ARMED'
        print(status, pin_digest(pin), json.dumps(pin, sort_keys=True))
        return
    if recovering:
        peer = socket.socket(fileno=0)
        peer.settimeout(15)
        require(struct.unpack('3i', peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[:2] == (pid, 0))
        proposal = json.loads(peer.makefile('rb').readline(4096))
        request = proposal['request']
        require(request['activeSha256'] == pin['activeSha256'])
    hold, _ = owner.read_state(marker)
    pending = owner.read_state(authority_file(state, pin, True))[0]
    anchor = verify_authority(pin, owner.read_state(armed)[0], hold, pending)
    require(re.fullmatch('[a-f0-9]{64}', anchor['activeSha256'])
            and owner.read_state(authority_file(state, anchor))[0] == anchor)
    if not recovering:
        require(hold is not None and pending == dict(predecessor=anchor, successor=pin))
        successor = pin
    else:
        record = proposal['record']
        if 'native' in pin['release']:
            owner.verify_standalone(record, host=PG_SOCKET)
        else:
            owner.verify_standalone(record)
        verify_guardian(pid, record)
        verify_fd9(directory, pid, record)
        verify_old_namespace(directory)
        hold = dict(activeSha256=anchor['activeSha256'])
        reply, successor = propose(pin, hold, request, record)
        publish(marker, hold)
    raw = owner.encode(hold)
    require(owner.read_state(marker)[1] == raw)
    domain = dict(pair.split('=', 1) for pair in json.loads(docker(
        'inspect', pin['fleet']['nginx']['container']))[0]['Config']['Env'])['DOMAIN']
    require(re.fullmatch('[a-z0-9.-]+', domain))
    for path in ('/', '/api/ready'):
        require(subprocess.check_output(['curl', '-q', '--noproxy', '*', '-sS', '--max-time', '5',
            '--resolve', domain + ':443:127.0.0.1', '-o', '/dev/null', '-w', '%{http_code}',
            'https://' + domain + path]) == b'503')
    require(observe(recovering, rebinding=not recovering) == (pin, directory, pid))
    if recovering:
        print('RUNTIME_INTERRUPTED_VERIFY_EXTERNAL_DELIVERIES', pin['activeSha256'], file=sys.stderr, flush=True)
        # Keep the original hold across repeated interruptions. Only the exact
        # successor bytes can continue this chain, even if the host dies here.
        publish(authority_file(state, successor, True),
                dict(predecessor=anchor, successor=successor))
        peer.sendall(owner.encode(reply))
        require(peer.recv(1) == b'1')
        require(observe(True) == (successor, directory, pid) and owner.read_state(marker)[1] == raw)
        peer.sendall(b'1')
        for _ in range(60):
            health = docker('inspect', '--format={{.State.Health.Status}}', pin['fleet']['backend']['container'])
            if health.strip() == b'healthy':
                break
            time.sleep(2)
    grants = api_grants(successor)
    if grants:
        require(observe(False, rebinding=True) == (successor, directory, pid)
                and owner.read_state(marker)[1] == raw)
        for file, grant in grants:
            trusted(file.parent, True)
            publish(file, grant)
        for _ in range(30):
            if all(docker('inspect', '--format={{.State.Health.Status}}', grant['container']).strip() == b'healthy'
                   for _, grant in grants):
                break
            time.sleep(2)
    require(observe(False) == (successor, directory, pid))
    publish(authority_file(state, successor), successor)
    require(owner.read_state(marker)[1] == raw and observe(False) == (successor, directory, pid))
    marker.unlink()
    sync(directory)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Report only the local check location. Subprocess errors may contain secrets.
        trace = sys.exc_info()[2]
        while trace.tb_next and trace.tb_next.tb_frame.f_code.co_filename == __file__:
            trace = trace.tb_next
        sys.exit(f'CRITICAL RUNTIME_RECOVERY_BLOCKED {trace.tb_frame.f_code.co_name}:{trace.tb_lineno}')
