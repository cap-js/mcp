using {repro} from '../db/schema';

@mcp
@requires: 'Reader'
service ReaderService {
  @readonly
  entity Notes      as projection on repro.Notes;

  // Exposed, but only readable for admins as a request target.
  @readonly
  @requires: 'Admin'
  entity Categories as projection on repro.Categories;
}

@requires: 'Admin'
service AdminService {
  entity Secrets as projection on repro.Secrets;
}
