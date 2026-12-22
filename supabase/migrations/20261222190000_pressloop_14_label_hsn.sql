-- HSN code of one label, printed on the vendor's order. Empty means the code in Settings. Additive.
alter table items add column label_hsn text check (label_hsn ~ '^[0-9]{4,8}$');
