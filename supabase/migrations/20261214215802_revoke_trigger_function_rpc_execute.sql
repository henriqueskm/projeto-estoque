-- Security advisor cleanup: enforce_item_subtype_integrity() is a trigger
-- function (SECURITY DEFINER) that was executable through /rest/v1/rpc by anon
-- and authenticated. Trigger functions are not called by clients, and the
-- EXECUTE privilege is only checked when a trigger is created, so revoking it
-- does not change how the existing triggers fire.
revoke execute on function public.enforce_item_subtype_integrity() from public, anon, authenticated;
