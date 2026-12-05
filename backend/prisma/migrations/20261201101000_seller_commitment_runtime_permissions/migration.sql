REVOKE ALL ON TABLE public.seller_commitment_revisions, public.seller_commitment_bulk_requests FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'sabalan_application_runtime') THEN
    REVOKE ALL ON TABLE public.seller_commitment_revisions, public.seller_commitment_bulk_requests FROM sabalan_application_runtime;
    GRANT SELECT, INSERT ON TABLE public.seller_commitment_revisions, public.seller_commitment_bulk_requests TO sabalan_application_runtime;
  END IF;
END $$;
