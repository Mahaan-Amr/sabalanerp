BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL timezone = 'UTC';
SET LOCAL datestyle = 'ISO, YMD';
SELECT json_build_object(
 'version', current_setting('server_version_num'),
 'system', (SELECT system_identifier::text FROM pg_control_system()),
 'operator', current_user, 'database', current_database(),
 'encoding', current_setting('server_encoding'),
 'checksums', current_setting('data_checksums'),
 'preload', current_setting('shared_preload_libraries'),
 'wal', current_setting('wal_level'),
 'databases', (SELECT json_agg(datname ORDER BY datname COLLATE "C") FROM pg_database),
 'locale', json_build_array(d.datcollate,d.datctype,d.datlocprovider,d.datcollversion,
                            pg_database_collation_actual_version(d.oid)),
 'unsupported', (SELECT count(*) FROM pg_database x WHERE
   (x.encoding,x.datcollate,x.datctype,x.datlocprovider,x.datcollversion,
    pg_database_collation_actual_version(x.oid)) IS DISTINCT FROM
   (d.encoding,d.datcollate,d.datctype,d.datlocprovider,d.datcollversion,
    pg_database_collation_actual_version(d.oid)))
   + (SELECT count(*) FROM pg_tablespace WHERE spcname NOT IN ('pg_default','pg_global'))
   + (SELECT count(*) FROM pg_replication_slots)
   + (SELECT count(*) FROM pg_prepared_xacts)
   + (SELECT count(*) FROM pg_subscription)
   + pg_is_in_recovery()::integer,
 'extensions', (SELECT json_agg(json_build_array(extname,extversion,nspname) ORDER BY e.oid)
                FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace),
 'roles', encode(sha256(convert_to(jsonb_build_array(
    (SELECT jsonb_agg(a ORDER BY oid) FROM pg_authid a),
    (SELECT jsonb_agg(m ORDER BY roleid,member) FROM pg_auth_members m),
    (SELECT jsonb_agg(s ORDER BY setdatabase,setrole) FROM pg_db_role_setting s)
 )::text,'UTF8')),'hex'),
 'ownership', encode(sha256(convert_to(jsonb_build_array(
    (SELECT jsonb_agg(x ORDER BY oid) FROM pg_database x),
    (SELECT jsonb_agg(n ORDER BY oid) FROM pg_namespace n WHERE nspname !~ '^pg_(toast_)?temp_'),
    (SELECT jsonb_agg(jsonb_build_array(oid,relname,relnamespace,relowner,relacl) ORDER BY oid)
     FROM pg_class WHERE relpersistence <> 't'),
    (SELECT jsonb_agg(a ORDER BY oid) FROM pg_default_acl a)
 )::text,'UTF8')),'hex')
) FROM pg_database d WHERE d.datname=current_database();
COMMIT;
