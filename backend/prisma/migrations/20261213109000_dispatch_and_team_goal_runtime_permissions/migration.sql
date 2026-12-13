DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'sabalan_application_runtime') THEN
    GRANT SELECT, INSERT ON TABLE public.sales_team_goals, public.sales_team_goal_members,
      public.sales_team_goal_revisions TO sabalan_application_runtime;
    GRANT UPDATE ("version", "archivedAt") ON TABLE public.sales_team_goals TO sabalan_application_runtime;

    GRANT SELECT, INSERT, UPDATE ON TABLE public.dispatch_delivery_receipts, public.dispatch_delivery_code_deliveries,
      public.dispatch_delivery_admission_fences TO sabalan_application_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.dispatch_delivery_code_attempt_limits TO sabalan_application_runtime;
    GRANT SELECT, INSERT ON TABLE public.dispatch_delivery_code_recoveries,
      public.dispatch_delivery_receipt_activation TO sabalan_application_runtime;
  END IF;
END $$;
