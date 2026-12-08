CREATE TABLE distinct_source(g, s, v, keep) AS VALUES
 ('A','x',1,true), ('A','x',2,true), ('A','y',1,true), ('A','y',2,true),
 ('B','x',1,true), ('B','x',2,true), ('B','x',3,true), ('B','y',NULL,true),
 ('C','y',NULL,true), ('C','x',4,false);
