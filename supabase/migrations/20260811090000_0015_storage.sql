-- =============================================================================
-- Rentroll — 0015 the media bucket
--
-- Photography is content in this product: every property has a gallery, every
-- unit has photos, a work order cannot be closed without evidence, and a
-- payment carries proof. None of that had anywhere to live — there was no
-- bucket at all, so every storage_path column in the schema pointed at nothing.
--
-- ONE PRIVATE BUCKET, REACHED ONLY THROUGH THE API.
--
-- The bucket is private and carries no policies for `authenticated` or `anon`.
-- That is deliberate. A browser holding an anon key must not be able to list or
-- fetch objects directly, because storage RLS would then have to re-implement
-- the four access layers that already live in the API — organisation, user
-- class, permission and property scope — and the two would drift.
--
-- Instead the API signs every upload and download with the service role, after
-- running the same access checks it runs for any other read. The object key
-- begins with the organisation id so that a signing bug is auditable and a
-- misdirected write is visible rather than silent.
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'rentroll',
  'rentroll',
  false,
  -- 15 MB. A phone photo from a caretaker standing in a stairwell is 3-8 MB;
  -- anything far past that is a video or a mistake.
  15728640,
  array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf']
)
on conflict (id) do update set
  public             = excluded.public,
  file_size_limit    = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- No policies are created for authenticated or anon on storage.objects for this
-- bucket. The service role bypasses RLS, which is the only role that touches it.
-- If a future change grants direct browser access, every one of the four access
-- layers must be reproduced here first.
