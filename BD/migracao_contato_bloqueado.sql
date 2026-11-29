-- Migração incremental para bancos existentes (não destrutiva).
-- Adiciona o indicador de bloqueio no WhatsApp Business à tabela CONTATO.

ALTER TABLE CONTATO
    ADD COLUMN bloqueado BOOLEAN NOT NULL DEFAULT FALSE;
