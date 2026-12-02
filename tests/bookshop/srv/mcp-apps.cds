using CatalogService from './cat-service';

extend service CatalogService {
  /** Open a book cover and read its opening pages. Try book 201 or 207 */
  function previewBook(book: Integer @mandatory) returns {
    ID: Integer;
    title: String;
    author: String;
    description: LargeString;
    price: Decimal;
    currency: String;
    stock: Integer;
    pages: many LargeString;
    source: String;
  };

  /** Explore stock levels and plan replenishment in an interactive inventory dashboard */
  function inventoryDashboard() returns many {
    ID: Integer;
    title: String;
    author: String;
    stock: Integer;
    price: Decimal;
    currency: String;
  };
}
