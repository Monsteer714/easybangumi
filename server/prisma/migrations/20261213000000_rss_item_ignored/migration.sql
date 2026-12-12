-- A deleted task must not be recreated by the next RSS sync.
ALTER TYPE "RssItemState" ADD VALUE 'IGNORED';
