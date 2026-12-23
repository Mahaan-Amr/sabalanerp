-- Posting history and credit reversals are append-only, including on correction.
DO $$
DECLARE
  runtime pg_catalog.pg_roles%ROWTYPE;
  target regclass;
  privileges text[];
BEGIN
  SELECT * INTO STRICT runtime FROM pg_catalog.pg_roles WHERE rolname = 'sabalan_application_runtime';
  IF runtime.rolsuper OR runtime.rolcreatedb OR runtime.rolcreaterole OR runtime.rolinherit
    OR runtime.rolreplication OR runtime.rolbypassrls
    OR EXISTS (SELECT FROM pg_catalog.pg_auth_members WHERE member = runtime.oid OR roleid = runtime.oid)
  THEN
    RAISE EXCEPTION 'PROJECT_RETURN_POSTING_RUNTIME_ROLE_UNEXPECTED';
  END IF;

  GRANT SELECT, INSERT ON TABLE public.project_return_postings, public.project_return_credit_reversals
    TO sabalan_application_runtime;

  FOREACH target IN ARRAY ARRAY['public.project_return_postings'::regclass, 'public.project_return_credit_reversals'::regclass]
  LOOP
    SELECT array_agg(acl.privilege_type ORDER BY acl.privilege_type) INTO privileges
    FROM pg_catalog.pg_class AS relation
    CROSS JOIN LATERAL pg_catalog.aclexplode(relation.relacl) AS acl
    WHERE relation.oid = target AND relation.relkind = 'r' AND relation.relowner <> runtime.oid
      AND acl.grantee <> relation.relowner
    HAVING bool_and(acl.grantee = runtime.oid AND acl.grantor = relation.relowner AND NOT acl.is_grantable);

    IF privileges IS DISTINCT FROM ARRAY['INSERT', 'SELECT']
      OR EXISTS (SELECT FROM pg_catalog.pg_attribute WHERE attrelid = target AND attacl IS NOT NULL)
    THEN
      RAISE EXCEPTION 'PROJECT_RETURN_POSTING_RUNTIME_ACL_UNEXPECTED: %', target;
    END IF;
  END LOOP;
END $$;
