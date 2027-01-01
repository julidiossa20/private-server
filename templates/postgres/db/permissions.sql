-- Permisos de la identidad de la aplicación (notas_app). El panel crea el rol
-- y ejecuta este archivo con el propietario después de las migraciones.
GRANT CONNECT ON DATABASE notas TO notas_app;
GRANT USAGE ON SCHEMA public TO notas_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO notas_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO notas_app;
