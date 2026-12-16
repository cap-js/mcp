namespace repro;

entity Notes {
  key ID       : Integer;
      title    : String;
      status   : String enum { open; closed; };
      priority : Integer enum { low = 1; high = 2; };
      category : Association to Categories;
      owner    : Association to Owners;
      parent   : Association to Notes;
}

entity Categories {
  key ID   : Integer;
      name : String;
}

// Not exposed by ReaderService: Notes.owner may only be used for its foreign key there.
entity Owners {
  key ID    : Integer;
      name  : String;
      email : String;
}

entity Secrets {
  key ID     : Integer;
      secret : String;
}
