-- Read-only dependency report for the isolated ERP contract witness.
-- Run through the verified QA PostgreSQL selector. An empty result only
-- covers the dependencies below. It is not a qualification or a grant.
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL statement_timeout = '5s';
DO $guard$
BEGIN
  IF current_database() <> 'sabalanerp_qa_road_legacy'
    OR NOT EXISTS (SELECT FROM public.users WHERE id='erp_road_native_fixture_admin'
      AND username='road-native' AND email='road-native@qa.invalid' AND role='ADMIN')
    OR NOT EXISTS (SELECT FROM public.crm_customers WHERE id='erp_road_fixture_customer'
      AND "firstName"='Road' AND "lastName"='QA Customer') THEN
    RAISE EXCEPTION 'Isolated ERP fixture required';
  END IF;
END
$guard$;
WITH requirements(relation, actions) AS (VALUES
  ('sub_services','SELECT LOCK'),
  ('stone_finishings','SELECT LOCK'),
  ('role_workspace_permissions','SELECT'),
  ('role_feature_permissions','SELECT'),
  ('workspace_permissions','SELECT'),
  ('feature_permissions','SELECT'),
  ('users','SELECT'),
  ('crm_customers','SELECT'),
  ('products','SELECT'),
  ('project_addresses','SELECT'),
  ('sales_contract_edit_sessions','SELECT INSERT UPDATE DELETE'),
  ('sales_contracts','SELECT INSERT UPDATE'),
  ('contract_items','SELECT INSERT'),
  ('sales_contract_product_graph_states','SELECT INSERT UPDATE'),
  ('sales_contract_product_graph_audits','SELECT INSERT'),
  ('sales_reporting_events','SELECT INSERT'),
  ('notification_policy_versions','SELECT INSERT'),
  ('notification_events','SELECT INSERT UPDATE'),
  ('accounting_customer_advance_movements','SELECT'),
  ('contract_public_confirmations','SELECT UPDATE'),
  ('contract_confirmation_audit_logs','SELECT INSERT'),
  ('contract_cancellation_notices','SELECT INSERT UPDATE'),
  ('contract_cancellation_notice_attempts','SELECT INSERT UPDATE')
), access AS (
  SELECT relation, action, to_regclass('public.' || relation) AS object_id,
    'sabalan_application_runtime'::regrole AS runtime
  FROM requirements CROSS JOIN LATERAL unnest(string_to_array(actions,' ')) AS a(action)
)
SELECT relation, action FROM access
WHERE CASE WHEN action='LOCK' THEN has_any_column_privilege(runtime,object_id,'UPDATE')
           ELSE has_table_privilege(runtime,object_id,action) END IS NOT TRUE
ORDER BY relation, action;
ROLLBACK;
