-- Give the space back to the operating system. VACUUM FULL rewrites the table and takes an
-- ACCESS EXCLUSIVE lock (reads and writes wait), so run it in a quiet window.
vacuum full public.support_tickets;
