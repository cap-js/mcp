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

  // @requires grants the reader, @restrict doesn't: CAP refuses reads, so must the tools.
  @readonly
  @requires: 'Reader'
  @restrict: [{grant: 'READ', to: 'Admin'}]
  @cds.redirection.target: false
  entity Restricted as projection on repro.Categories;

  // Same for actions: listed only if both annotations grant the user.
  @requires: 'Reader'
  @restrict: [{to: 'Admin'}]
  action adminReport() returns String;
}

@requires: 'Admin'
service AdminService {
  entity Secrets as projection on repro.Secrets;
}
