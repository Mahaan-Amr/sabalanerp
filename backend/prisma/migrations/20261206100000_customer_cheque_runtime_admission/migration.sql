-- Keep the decision separate from the byte-verified checkpoint metadata. The runtime can evaluate a
-- release-scoped decision but cannot add it or change the deployment record.
ALTER TABLE public.deployment_operations ADD COLUMN "customerChequeAdmission" jsonb;

CREATE FUNCTION public.customer_cheque_scope_runtime_admitted(p_scope text, p_commit text, p_release_id text)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT session_user = 'sabalan_application_runtime'
    AND COALESCE(p_commit ~ '^[0-9a-f]{40}$', false)
    AND COALESCE(p_scope IN ('receipt', 'lifecycle'), false)
    AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles AS runtime WHERE runtime.rolname = session_user
        AND NOT (runtime.rolsuper OR runtime.rolcreatedb OR runtime.rolcreaterole OR runtime.rolinherit
          OR runtime.rolreplication OR runtime.rolbypassrls)
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members AS membership
          WHERE membership.roleid = runtime.oid OR membership.member = runtime.oid)
    )
    AND EXISTS (
      SELECT 1
      FROM public.deployment_operations AS deployment
      CROSS JOIN LATERAL (
        SELECT deployment."checkpointJson" AS checkpoint,
          deployment."customerChequeAdmission" AS decision
      ) AS evidence
      WHERE deployment."targetCommit" = p_commit
        AND deployment."releaseId" = p_release_id
        AND deployment.phase IN ('TRAFFIC_OPENED', 'COMPLETED', 'COMPLETED_WITH_NOTIFICATION_FAILURE')
        AND evidence.checkpoint ->> 'deploymentId' = deployment.id
        AND evidence.checkpoint ->> 'releaseId' = p_release_id
        AND evidence.checkpoint ->> 'checksum' ~ '^[0-9a-f]{64}$'
        AND evidence.checkpoint -> 'localVerified' = 'true'::jsonb
        AND evidence.checkpoint -> 'remoteVerified' = 'true'::jsonb
        AND evidence.checkpoint -> 'restoreVerified' = 'true'::jsonb
        AND evidence.checkpoint -> 'manifestReadable' = 'true'::jsonb
        AND evidence.decision ->> 'format' = 'sabalan-customer-cheque-admission/v1'
        AND evidence.decision ->> 'deploymentId' = deployment.id
        AND evidence.decision ->> 'releaseId' = p_release_id
        AND evidence.decision ->> 'buildCommit' = p_commit
        AND evidence.decision ->> 'checkpointSha256' = evidence.checkpoint ->> 'checksum'
        AND evidence.decision ->> 'manifestSha256' ~ '^[0-9a-f]{64}$'
        AND evidence.decision -> 'lifecycle' = 'true'::jsonb
        AND (p_scope = 'lifecycle' OR evidence.decision -> 'receipt' = 'true'::jsonb)
    );
$$;
REVOKE ALL ON FUNCTION public.customer_cheque_scope_runtime_admitted(text, text, text) FROM PUBLIC;

CREATE FUNCTION public.customer_cheque_receipt_runtime_admitted(p_commit text, p_release_id text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT public.customer_cheque_scope_runtime_admitted('receipt', p_commit, p_release_id);
$$;
REVOKE ALL ON FUNCTION public.customer_cheque_receipt_runtime_admitted(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.customer_cheque_receipt_runtime_admitted(text, text) TO sabalan_application_runtime;

CREATE FUNCTION public.customer_cheque_lifecycle_runtime_admitted(p_commit text, p_release_id text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT public.customer_cheque_scope_runtime_admitted('lifecycle', p_commit, p_release_id);
$$;
REVOKE ALL ON FUNCTION public.customer_cheque_lifecycle_runtime_admitted(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.customer_cheque_lifecycle_runtime_admitted(text, text) TO sabalan_application_runtime;
