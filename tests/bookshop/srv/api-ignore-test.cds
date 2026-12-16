using {sap.capire.bookshop as my} from '../db/schema';

@mcp
service ApiIgnoreTestService {

  entity BooksWithIgnored as projection on my.Books {
    key ID,
    title,
    stock,
    @cds.api.ignore
    descr,
    @cds.api.ignore
    price,
    @cds.api.ignore
    currency
  } where ID < 1000; // exclude test-seed range

  @cds.api.ignore
  entity HiddenEntity {
    key ID : UUID;
    secretData : String;
  }

  entity VisibleAuthors as projection on my.Authors {
    key ID,
    name
  };

  // Paths from a visible entity into ignored elements and an ignored entity
  @cds.api.ignore
  entity HiddenGenres as projection on my.Genres;

  entity BooksOfAuthors as projection on my.Books {
    key ID,
    title,
    @cds.api.ignore
    price,
    author : redirected to AuthorsWithBooks,
    genre  : redirected to HiddenGenres
  };

  entity AuthorsWithBooks as projection on my.Authors {
    key ID,
    name,
    books : redirected to BooksOfAuthors
  };

  @cds.api.ignore
  action hiddenAction(secret : String) returns String;

  @cds.api.ignore
  function hiddenFunction() returns Integer;

  action visibleAction(message : String) returns String;

  function visibleFunction(x : Integer) returns Integer;
}
