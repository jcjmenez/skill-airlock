// SHA-256 of the schema files that Anthropic ships inside its own docx, xlsx and pptx skills.
// They are public Office document schemas with no instructions in them, so they need no review.
// A file counts as known only when its whole content matches.
export const KNOWN_FILES = new Set([
  '41b93bd8857cc68b1e43be2806a872d736a9bdd6566900062d8fdb57d7bbb354', // dml-chart.xsd
  '3fd0586f2637b98bb9886f0e0b67d89e1cc987c2d158cc7deb5f5b9890ced412', // dml-chartDrawing.xsd
  '29b254ee0d10414a8504b5a08149c7baec35a60d5ff607d6b3f492aa36815f40', // dml-diagram.xsd
  '5cb76dabd8b97d1e9308a1700b90c20139be4d50792d21a7f09789f5cccd6026', // dml-lockedCanvas.xsd
  '5375417f0f5394b8dd1a7035b9679151f19a6b65df309dec10cfb4a420cb00e9', // dml-main.xsd
  '5d389d42befbebd91945d620242347caecd3367f9a3a7cf8d97949507ae1f53c', // dml-picture.xsd
  'b4532b6d258832953fbb3ee4c711f4fe25d3faf46a10644b2505f17010d01e88', // dml-spreadsheetDrawing.xsd
  'bdad416b096b61d37b71603b2c949484f9070c830bdaeba93bf35e15c8900614', // dml-wordprocessingDrawing.xsd
  '3a37e461ecf5a8670fdec34029703401f8728ab9c96ec1739a6ae58d55212413', // mc.xsd
  '9e0b7209fc69ab11987900404540969976000c5ebe4d4f58c43dc3842886bf3a', // opc-contentTypes.xsd
  '451958454e8588dfc7cd945981ada142ca06ff3307937f5700df059c2b307fa8', // opc-coreProperties.xsd
  '6de111e11403f7cd49027400755bae0ea1cabef2815f09bd40a24f0017613b24', // opc-digSig.xsd
  'f565adfef5a502044abc3a9153e157edc25af78304d335994afb958874b15e26', // opc-relationships.xsd
  'd173c3e5d61e42e2e3a97226c632fd2ab7cc481fc4e492365b87024ab546daff', // pml.xsd
  '3c6709101c6aaa82888df5d8795c33f9e857196790eb320d9194e64be2b6bdd8', // shared-additionalCharacteristics.xsd
  '0b364451dc36a48dd6dae0f3b6ada05fd9b71e5208211f8ee5537d7e51a587e2', // shared-bibliography.xsd
  'e2abacbb9a55ce1365f8961bc1b1395bbc811e512b111000d8c333f98458dece', // shared-commonSimpleTypes.xsd
  '0ef4bb354ff44b923564c4ddbdda5987919d220225129ec94614a618ceafc281', // shared-customXmlDataProperties.xsd
  '0d103b99a4a8652f8871552a69d42d2a3760ac6a5e3ef02d979c4273257ff6a4', // shared-customXmlSchemaProperties.xsd
  '9c085407751b9061c1f996f6c39ce58451be22a8d334f09175f0e89e42736285', // shared-documentPropertiesCustom.xsd
  'bc92e36ccd233722d4c5869bec71ddc7b12e2df56059942cce5a39065cc9c368', // shared-documentPropertiesExtended.xsd
  '7b5b7413e2c895b1e148e82e292a117d53c7ec65b0696c992edca57b61b4a74b', // shared-documentPropertiesVariantTypes.xsd
  '3213ef1631606250f5010b42cad7ef716f7c59426367798e33c374c0ec391d3a', // shared-math.xsd
  '12264f3c03d738311cd9237d212f1c07479e70f0cbe1ae725d29b36539aef637', // shared-relationshipReference.xsd
  'beffeed56945c22a77440122c8bdc426f3fcbe7f3b12ea0976c770d1f8d54578', // sml.xsd
  'f5ee623b08b6a66935e5aced2f5d8ad0fc71bf9e8e833cd490150c0fa94b8763', // vml-main.xsd
  '585bedc1313b40888dcc544cb74cd939a105ee674f3b1d3aa1cc6d34f70ff155', // vml-officeDrawing.xsd
  '133c9f64a5c5d573b78d0a474122b22506d8eadb5e063f67cdbbb8fa2f161d0e', // vml-presentationDrawing.xsd
  '6bdeb169c3717eb01108853bd9fc5a3750fb1fa5b82abbdd854d49855a40f519', // vml-spreadsheetDrawing.xsd
  '475dcae1e7d1ea46232db6f8481040c15e53a52a3c256831d3df204212b0e831', // vml-wordprocessingDrawing.xsd
  '568b26ee156cb9549aa439ca2158965f77b7c1602b7e0316f40ac6cf586e35f2', // wml-2010.xsd
  '0fa75578a000439a7988ba0c59fdc69f774bbd416cbacc14d07125b3f686cb74', // wml-2012.xsd
  'be0ff793a22dd31384650c3a4da14c2fa8062751c2e97b0e5ee852bda13c60ad', // wml-2018.xsd
  'fddc2b880cabb9005aebbc7e783e53c19fec1c03df7d0e2f2076a33a0fdfd081', // wml-cex-2018.xsd
  '127ca209fa73d7cb708449cb355c871867948a96e4a74f7bf5811ef62d17991d', // wml-cid-2016.xsd
  '842e7163409c8d74f4d7088a8bc99500d80bc75332681a0980055b08f374a604', // wml-sdtdatahash-2020.xsd
  '16f6f8072249f431370723c2cd8974672e0d9c897e00e97dd918079df934871b', // wml-symex-2015.xsd
  'c2dd9f61f892deae6acd8d20771ea79b12018af25f3bf8d06639c8542d218cfd', // wml.xsd
  'a539aa2fb154fa50e0f5cc97e6ad7cbc66f8ec3e3746f61ec6a8b0d5d15ecdf2', // xml.xsd
])
