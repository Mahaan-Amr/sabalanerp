"""Private comparison of an initial installation against the custodian's readback."""
import hashlib
import hmac

from erp_sms_custody import _validated_pair
from erp_sms_return import sms_installation_bytes


def _compare_initial_installation(installation_bytes, *, operation, identity, target,
                                  receipt_sha256, activation_micros):
    """Only installation_bytes comes from the sender. The owner authenticates
    all keyword arguments under its live session before this comparison.
    """
    try:
        if type(installation_bytes) is not bytes or not 0 < len(installation_bytes) <= 16384:
            raise ValueError
        if type(identity) is not dict:
            raise ValueError
        database = identity.copy()
        expected = sms_installation_bytes(database, {
            'deploymentId': operation,
            'targetCommit': target,
            'receiptSha256': receipt_sha256,
            'activationMicros': activation_micros,
            'productionAdmission': False,
        })
        if not hmac.compare_digest(installation_bytes, expected):
            raise ValueError
        # The catalog receipt digest and the digest of the complete canonical
        # installation record cover different bytes.
        pair = {'installation_bytes': installation_bytes,
                'installation_sha256': hashlib.sha256(expected).hexdigest()}
        if _validated_pair(pair, operation, database) != ('installation.json', expected):
            raise ValueError
        return pair
    except Exception:
        raise ValueError('ERP_SMS_INITIAL_INSTALLATION_MISMATCH') from None
