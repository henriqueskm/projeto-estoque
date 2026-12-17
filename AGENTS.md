# AGENTS.md — Negócios K

## 1. Sobre o projeto

Negócios K é um aplicativo web de controle de estoque especializado em servoembreagens.

O sistema será utilizado principalmente pelo celular, mas também deve funcionar muito bem em computadores.

O estoque é único e compartilhado por vários usuários.

Todos os usuários possuem as mesmas permissões.

O login individual existe principalmente para registrar quem realizou cada operação no estoque.

O sistema não é um SaaS neste momento.

Não implementar:
- múltiplas empresas;
- múltiplos estoques;
- planos;
- assinaturas;
- cobrança;
- permissões complexas por usuário.

---

## 2. Stack principal

Utilizar:

- Next.js
- TypeScript
- App Router
- Tailwind CSS
- Supabase
- PostgreSQL
- Supabase Auth
- Supabase Storage
- OpenAI API (Responses para texto/router/foto; transcrição de áudio)
- GitHub
- Vercel

Não adicionar bibliotecas ou dependências sem necessidade clara.

Antes de instalar uma nova dependência, verificar se a funcionalidade pode ser implementada com as ferramentas já existentes.

---

## 3. Princípios de desenvolvimento

Priorizar:

- simplicidade;
- legibilidade;
- código organizado;
- tipagem forte com TypeScript;
- componentes reutilizáveis quando fizer sentido;
- funções pequenas e claras;
- nomes descritivos;
- baixo acoplamento;
- segurança;
- integridade dos dados.

Não criar abstrações complexas antes de existir necessidade real.

Evitar overengineering.

Não implementar funcionalidades fora do escopo solicitado pelo prompt atual.

Ao receber uma tarefa:

1. analisar os arquivos existentes;
2. entender os padrões já utilizados;
3. apresentar um plano curto quando a alteração for relevante;
4. implementar somente o escopo solicitado;
5. executar verificações apropriadas;
6. informar os arquivos alterados e o resultado dos testes.

---

## 4. Interface e experiência do usuário

O nome exibido no sistema é:

Negócios K

O design deve ser:

- claro;
- moderno;
- simples;
- responsivo;
- mobile first;
- com alto contraste;
- fácil de ler;
- fácil de operar.

Usar predominantemente:

- fundo claro;
- cartões claros;
- textos escuros;
- bom espaçamento;
- botões grandes;
- áreas de toque confortáveis no celular.

Cores podem ajudar a identificar operações:

- verde para entradas e confirmações;
- vermelho para saídas e alertas críticos;
- amarelo ou laranja para atenção e estoque baixo;
- azul para ações e informações gerais.

Nunca depender somente da cor para comunicar uma informação.

O usuário deve conseguir executar as operações principais com poucos cliques.

---

## 5. Tela inicial

A tela inicial deve priorizar ações operacionais.

Elementos principais:

- título "Negócios K";
- pesquisa por código, descrição ou modelo;
- botão Entrada;
- botão Saída;
- botão Pedido por foto;
- botão Assistente IA.

Também pode apresentar de forma secundária:

- estoque baixo;
- itens zerados;
- últimas movimentações;
- peças mais movimentadas;
- resumo do estoque.

Não transformar a tela inicial em um dashboard excessivamente carregado.

---

## 6. Tipos principais de itens

O estoque trabalha com:

1. Servoembreagens
2. Kits de instalação
3. Jogos de reparo
4. Peças avulsas

Cada item físico possui um código próprio.

O catálogo será relativamente fixo.

Depois da carga inicial dos produtos, novos cadastros deverão acontecer raramente.

---

## 7. Servoembreagens

Cada modelo de servoembreagem possui:

- código;
- descrição;
- modelo.

Exemplo:

Código:
2

Descrição:
SERVO MBF-025

O código "2" identifica o modelo do servo sem kit.

---

## 8. Kits de instalação

Cada kit de instalação é um item físico independente e possui seu próprio código.

Exemplo:

Código do kit:
KT-18

Um kit pode estar:

- avulso no estoque;
- associado a um servo dentro de uma caixa.

O sistema deve manter controle dessas duas situações.

---

## 9. Configurações comerciais

Existem códigos utilizados pela operação para representar uma combinação específica entre servo e kit.

Exemplo:

Código comercial:
2A

Representa:

SERVO MBF-025
+
Kit de instalação KT-18

Portanto:

2A NÃO é o código físico do kit.

2A é o código de uma configuração comercial.

KT-18 é o código físico do kit.

A estrutura deve permitir:

- pesquisar 2A;
- pesquisar MBF-025;
- pesquisar KT-18.

Essas buscas devem permitir encontrar as relações correspondentes.

Exemplo conceitual:

2A
├── Servo: MBF-025
└── Kit: KT-18

---

## 10. Regra de modelagem de configurações

Nunca tratar "Servo MBF-025 + Kit KT-18" como um novo item físico independente.

Existem fisicamente:

- 1 servo;
- 1 kit.

A configuração 2A representa a associação desses dois itens.

Isso é necessário porque o kit pode ser retirado do servo ou um kit avulso pode ser adicionado ao servo.

---

## 11. Servo sem kit

Um servo pode estar armazenado sem kit.

Exemplo:

MBF-025 sem kit:
10 unidades.

---

## 12. Servo com kit

Um servo pode estar armazenado com um kit compatível.

Exemplo:

Configuração 2A:

Servo MBF-025
+
Kit KT-18

Quantidade montada:
5 unidades.

A consulta do servo MBF-025 deve conseguir mostrar:

- total de servos;
- quantidade sem kit;
- quantidade em cada configuração comercial.

---

## 13. Kits avulsos

O sistema deve controlar a quantidade de kits disponíveis de forma avulsa.

Exemplo:

KT-18 avulsos:
3 unidades.

O total físico de kits KT-18 pode ser calculado considerando:

kits KT-18 avulsos
+
kits KT-18 atualmente associados a servos.

---

## 14. Montagem de kit

Montagem é uma movimentação interna.

Exemplo:

Montar 1 configuração 2A.

Operação:

- MBF-025 sem kit: -1
- KT-18 avulso: -1
- Configuração 2A: +1

O total físico de servos não muda.

O total físico de kits não muda.

A operação apenas altera a configuração do estoque.

Montagem não deve ser contabilizada como venda ou saída externa.

---

## 15. Desmontagem de kit

Desmontagem é uma movimentação interna.

Exemplo:

Desmontar 1 configuração 2A.

Operação:

- Configuração 2A: -1
- MBF-025 sem kit: +1
- KT-18 avulso: +1

O total físico dos itens não muda.

Desmontagem não deve ser contabilizada como venda ou entrada externa.

---

## 16. Regra fundamental de consistência

Montar ou desmontar um kit nunca pode criar ou destruir itens físicos.

Toda operação composta deve ocorrer dentro de uma transação no banco de dados.

Se qualquer parte da operação falhar, nenhuma alteração deve permanecer.

Quantidades nunca podem ficar negativas.

---

## 17. Jogos de reparo

Jogos de reparo são itens independentes.

Cada jogo possui:

- código;
- descrição;
- quantidade.

Pode existir relação de compatibilidade entre um jogo de reparo e um ou mais modelos de servo.

Um jogo de reparo pode ser vendido separadamente.

---

## 18. Peças avulsas

Peças avulsas são itens independentes.

Possuem:

- código;
- descrição;
- quantidade.

Quando aplicável, podem possuir relação com determinados modelos de servo.

---

## 19. Entrada de estoque

O fluxo principal de entrada ocorre quando o usuário retira peças no fornecedor.

Existem duas formas principais.

### Entrada por conversa

Exemplo:

"Peguei 10 servos MBF-025 e 5 kits KT-18."

A IA interpreta.

O backend valida.

O sistema apresenta uma prévia.

O usuário confirma.

Somente então o estoque é alterado.

### Entrada por foto

O usuário envia uma foto do pedido realizado ao fornecedor e informa que retirou aqueles itens.

A IA deve tentar identificar:

- códigos;
- descrições;
- quantidades.

Depois deve relacionar os itens ao catálogo existente.

O usuário deve revisar e confirmar antes da entrada.

---

## 20. Saída de estoque

O fluxo principal de saída ocorre após vendas realizadas pelo Mercado Livre.

Depois de levar os pedidos ao Correio, o usuário pode informar à IA os itens enviados no dia.

Exemplo:

"Hoje saíram 2 unidades de 2A e 3 reparos X."

A IA interpreta.

O backend valida.

O usuário confere.

O usuário confirma.

Somente então a baixa é executada.

---

## 21. Venda de servo sem kit a partir de servo com kit

Pode acontecer de não haver um servo sem kit disponível, mas existir um servo montado com kit.

O usuário pode retirar o kit e enviar somente o servo.

Exemplo:

Desmontar 1 configuração 2A e enviar somente o MBF-025.

Resultado:

- servo sai fisicamente do estoque;
- KT-18 fica no estoque como kit avulso.

Essa operação deve manter o kit corretamente contabilizado.

---

## 22. Venda de servo com kit usando kit avulso

Pode acontecer de existir:

- servo sem kit;
- kit compatível avulso.

O usuário pode montar a configuração e realizar a saída.

Exemplo:

Venda de 1 unidade 2A.

O sistema pode utilizar:

- 1 MBF-025 sem kit;
- 1 KT-18 avulso.

Depois registrar a saída da configuração comercial 2A.

Tudo deve ocorrer de forma transacional.

---

## 23. Usuários e auditoria

Todos os usuários têm acesso a todas as funcionalidades.

Não implementar níveis de permissão inicialmente.

Toda alteração no estoque deve registrar:

- usuário responsável;
- data;
- horário;
- tipo de operação;
- origem da operação;
- item;
- quantidade anterior;
- alteração;
- quantidade posterior.

O histórico não deve ser apagado.

Desfazer uma operação deve gerar uma nova movimentação inversa.

---

## 24. Tipos de movimentação

Diferenciar:

- entrada;
- saída;
- ajuste;
- montagem;
- desmontagem;
- reversão.

Também registrar a origem:

- manual;
- IA;
- foto do pedido.

Movimentações internas de montagem e desmontagem não devem entrar nas estatísticas de vendas ou saídas externas.

---

## 25. Inteligência Artificial

A IA funciona como interface para interpretar comandos e consultar informações.

A IA pode:

- consultar estoque;
- pesquisar códigos;
- consultar modelos;
- consultar kits;
- consultar configurações comerciais;
- consultar reparos;
- consultar compatibilidades;
- preparar entradas;
- preparar saídas;
- preparar montagens;
- preparar desmontagens;
- consultar histórico;
- consultar estatísticas.

A IA NUNCA deve alterar diretamente o banco de dados.

Fluxo obrigatório:

usuário faz pedido
→ IA interpreta
→ backend valida
→ sistema gera proposta
→ usuário confere
→ usuário confirma
→ backend executa
→ histórico é registrado.

---

## 26. Ações da IA

Toda ação que altere estoque deve ser inicialmente uma proposta.

Estados sugeridos:

- pending;
- confirmed;
- cancelled;
- expired;
- error.

Somente uma ação confirmada pelo usuário pode gerar movimentação real.

---

## 27. Estatísticas

As estatísticas devem utilizar movimentações externas reais.

Exemplos:

- servos que mais saem;
- modelos que mais saem;
- configurações comerciais que mais saem;
- servos vendidos com kit;
- servos vendidos sem kit;
- kits vendidos avulsos;
- kits mais utilizados;
- reparos que mais saem;
- peças avulsas que mais saem;
- quantidade de saídas por período;
- itens sem movimentação;
- estoque baixo;
- estoque zerado;
- comparação entre períodos;
- média diária;
- média semanal;
- média mensal.

Nunca contar montagem ou desmontagem interna como venda.

---

## 28. Banco de dados

Usar PostgreSQL no Supabase.

Usar:

- UUIDs como identificadores internos;
- códigos de negócio em campos próprios;
- foreign keys;
- constraints;
- índices quando necessários;
- migrations para alterações estruturais.

Não alterar manualmente o schema de produção sem migration correspondente.

Os códigos de negócio devem ser preservados exatamente como cadastrados.

Exemplos:

- 2
- 2INV
- 2A
- KT-18

Não assumir que códigos similares representam o mesmo item.

---

## 29. Segurança dos dados

Nunca expor:

- SUPABASE_SERVICE_ROLE_KEY;
- OPENAI_API_KEY;
- secrets;
- tokens privados.

Secrets devem existir apenas no servidor ou em variáveis de ambiente apropriadas.

Nunca colocar secrets no código do frontend.

---

## 30. Testes e validação

Após alterações relevantes:

- verificar TypeScript;
- executar lint;
- executar testes existentes;
- executar build quando apropriado.

Não considerar uma tarefa concluída quando existem erros conhecidos relacionados à alteração.

Não corrigir problemas não relacionados ao escopo sem autorização, a menos que impeçam diretamente a tarefa atual.

---

## 31. Regra de escopo para o Codex

Não implementar antecipadamente funcionalidades futuras.

Quando receber um prompt específico:

implementar somente o solicitado.

Não:

- redesenhar toda a arquitetura;
- trocar tecnologias;
- adicionar bibliotecas sem necessidade;
- implementar funcionalidades futuras;
- modificar banco sem necessidade;
- remover código existente sem entender seu uso.

Quando houver dúvida relevante sobre uma regra de negócio, parar e perguntar antes de assumir.

---

## 32. Prioridade atual do desenvolvimento

A ordem geral do projeto é:

1. Estrutura inicial
2. Supabase
3. Banco de dados
4. Autenticação
5. Estoque básico
6. Configurações comerciais
7. Montagem e desmontagem
8. Histórico
9. Interface e dashboard
10. Estatísticas
11. Assistente IA
12. Entrada por foto
13. Testes
14. Deploy

Não pular etapas sem solicitação explícita.

---

## 33. Identidade visual da NK Servos

A identidade do sistema interno deve seguir uma linguagem industrial moderna,
profissional, forte e limpa.

Tokens oficiais da marca:

- `--brand-charcoal: #171D21`
- `--brand-charcoal-soft: #252C31`
- `--brand-gold: #D99A3D`
- `--brand-gold-dark: #A96D1F`
- `--brand-gold-soft: #F5E4BE`
- `--app-background: #F6F5F1`
- `--surface: #FFFFFF`
- `--text-primary: #20252A`
- `--text-muted: #667078`
- `--border-neutral: #D9D8D2`

O carvão, o dourado e o branco formam a base neutra da marca. As cores
operacionais devem manter seu significado:

- verde para entrada, saldo suficiente e sucesso;
- vermelho para saída, saldo insuficiente e erro;
- dourado ou âmbar para marca, atenção e ações neutras importantes;
- azul para informação;
- violeta para configuração comercial e montagem automática, quando
  necessário.

Nunca substituir o verde ou o vermelho operacional pelo dourado da marca.
Garantir contraste equivalente a WCAG AA e nunca depender somente da cor para
comunicar estado.

### Imagens técnicas de códigos comerciais — diretriz futura

- códigos comerciais poderão ter imagem técnica associada;
- ao clicar no código ou na miniatura, a imagem abrirá em visualizador de tela
  cheia;
- o visualizador usará fundo carvão ou preto;
- o código comercial ficará destacado em dourado;
- os controles de fechar e zoom serão brancos;
- o visualizador terá suporte a celular;
- a imagem inteira ficará inicialmente visível, com possibilidade de
  ampliação;
- um mesmo arquivo poderá atender aliases, como `1B` e `1D`, quando essa
  associação estiver definida no catálogo;
- a associação da imagem será feita por dados, nunca pelo nome do arquivo
  inferido no frontend.

---

## 34. Risco pendente — perfis ativos sem nome

Usuários ativos com `public.profiles.name` nulo ou vazio prejudicam a
identificação visual e podem reduzir a qualidade da auditoria das operações.

Enquanto não existir uma administração completa de usuários:

- a interface deve mostrar `Nome não cadastrado`;
- nunca usar a parte inicial do e-mail como nome oficial;
- orientar que o administrador complete o cadastro;
- manter `public.profiles.name` como única origem do nome do usuário.

---

## 35. Pedidos de fornecedor

- um pedido acompanha uma negociação com o fornecedor;
- pedido e retirada no fornecedor não movimentam estoque;
- `picked_quantity` significa quantidade já retirada no fornecedor;
- retirada parcial sempre é registrada por quantidade;
- entrada no estoque é uma ação posterior e separada;
- deve ser preservada a regra
  `stocked_quantity <= picked_quantity <= ordered_quantity`;
- com cancelamento, `picked_quantity + cancelled_quantity` nunca pode exceder
  `ordered_quantity`;
- o status do pedido representa o andamento da retirada no fornecedor, não a
  entrada no estoque;
- código comercial é um alias da configuração física e nunca cria estoque ou
  configuração adicional;
- a futura entrada vinculada ao pedido deve reutilizar as operações
  transacionais de estoque e manter auditoria própria.

## 36. Finalização e histórico de pedidos de fornecedor

- pedidos ativos são os pedidos não cancelados e ainda não finalizados;
- o histórico contém pedidos cancelados ou finalizados;
- finalizar um pedido encerra somente a operação atual de retirada no
  fornecedor;
- finalizar um pedido não significa que toda a quantidade retirada já entrou
  no estoque;
- pedidos finalizados ainda podem conter quantidade aguardando entrada no
  estoque;
- a entrada futura vinculada ao pedido pode atualizar somente
  `stocked_quantity` e os metadados próprios dessa operação;
- pedidos finalizados são imutáveis para edição de cabeçalho, alteração de
  itens, retirada e cancelamento;
- toda finalização deve ser transacional, idempotente e auditável;
- registrar sempre quem finalizou, quando finalizou, o snapshot do nome e a
  observação opcional;
- a interface deve separar pedidos ativos do histórico;
- a tela atual de Pedidos não deve misturar pedidos encerrados na listagem
  operacional;
- o histórico futuro deve permitir consulta e detalhamento, nunca edição
  operacional;
- finalização e cancelamento são formas distintas de encerramento;
- em qualquer inconsistência defensiva, a finalização prevalece na
  classificação de histórico.

## 37. Entrada no estoque vinculada a pedidos de fornecedor

- disponível para entrada é sempre
  `picked_quantity - stocked_quantity`;
- a entrada pode ser parcial e o mesmo item do pedido pode receber múltiplas
  entradas até esgotar essa disponibilidade;
- cada confirmação cria um `movement_batch` real de entrada e atualiza
  `stocked_quantity` na mesma transação;
- itens avulsos entram como itens físicos e Caixas completas entram como a
  configuração física compartilhada;
- o alias comercial é apenas referência do pedido e nunca duplica a
  configuração ou o saldo;
- pedidos finalizados podem receber as quantidades retiradas ainda pendentes de
  entrada;
- pedidos cancelados podem receber somente o que já foi retirado, nunca a
  quantidade cancelada;
- a entrada não altera status, `finalized_at`, cancelamento ou
  `closure_kind` do pedido;
- por usar o fluxo normal de entrada, a operação conta como entrada externa nas
  Estatísticas;
- nunca alterar `supplier_order_items.stocked_quantity` diretamente: toda
  escrita deve passar pela operação transacional, idempotente e auditável de
  entrada vinculada ao pedido.

## 38. Respostas estruturadas da Assistente IA

- alertas de reposição da Assistente devem usar cards estruturados construídos
  pelo backend com dados reais do catálogo e do estoque;
- os cards exibem `Cód.` antes do código e abrem o item ou a configuração
  física correspondente na tela Estoque;
- fotos e galerias reutilizam os componentes de mídia existentes;
- um kit avulso continua apontando para o item físico, mesmo quando suas fotos
  vêm de configurações compatíveis;
- aliases comerciais compartilham a mesma configuração física e não duplicam
  saldo nem foto;
- consultas claras de foto por código são determinísticas e não usam Gemini;
- IDs, links internos e URLs de mídia nunca podem ser escolhidos livremente
  pelo modelo;
- respostas gerais continuam textuais e usam o componente de texto existente.

## 39. Consultas de pedidos pela Assistente IA

- a Assistente consulta pedidos de fornecedor somente em modo leitura;
- consultas claras por negociação, data, período, status, encerramento,
  retirada pendente, entrada pendente e código de catálogo devem ser
  determinísticas e não usam Gemini;
- `COMPLETED` significa retirada concluída e não significa pedido finalizado;
- pedido finalizado é identificado exclusivamente por
  `closure_kind = FINALIZED`;
- pedidos ativos e de histórico seguem, respectivamente,
  `is_active_order` e `is_in_history` da view oficial;
- quantidades pendentes usam sempre `waiting_pickup_quantity` e
  `waiting_stock_quantity` das views oficiais;
- o código do item do pedido é o snapshot registrado na linha e não deve ser
  reinterpretado por aliases atuais do catálogo;
- listas estruturadas mostram no máximo dez pedidos e informam quantos
  resultados adicionais existem;
- IDs, links e mídia dos pedidos são construídos no backend com UUIDs reais e
  nunca escolhidos livremente pelo modelo;
- links de pedidos apontam apenas para `/pedidos`, com `view` validada e
  `order` contendo um UUID real;
- contexto de pedido é efêmero, separado do contexto de estoque e somente pode
  ser definido depois que um único pedido real for resolvido;
- consultas por código dentro de Pedidos usam correspondência exata nos
  snapshots da linha e não expandem automaticamente para aliases equivalentes;
- quando um código é filtrado, os cards e agregados mostram as quantidades
  oficiais das linhas correspondentes, nunca os totais gerais do Pedido como
  se pertencessem ao código;
- o contexto efêmero de código em Pedidos é separado tanto do contexto de
  Pedido quanto do contexto de item no Estoque;
- a Assistente nunca altera um pedido por conta própria;
- a retirada dos itens prontos pode ser pedida em linguagem livre: a Assistente
  só prepara a prévia com os dados oficiais e o usuário confirma no botão; a
  confirmação registra a retirada e a entrada no estoque na mesma operação
  transacional e idempotente.

## 40. Consultas exatas de itens pela Assistente IA

- consultas exatas de item ou Caixa completa usam o bloco estruturado
  `inventory_item_summary`, construído pelo backend com dados reais;
- a resposta é curta: uma frase direta com o número pedido e o mínimo, a linha
  `Cód.` + descrição e os botões de foto e de abrir no Estoque, sem card de
  métricas;
- composição e usos só aparecem quando a pergunta for sobre eles;
- estoque mínimo e situação seguem as mesmas regras oficiais usadas pelos
  alertas de estoque;
- Caixa completa mostra somente o saldo da configuração física montada;
- Servoembreagem e Kit de instalação mostram o saldo físico do item, sem
  transformar o alvo em configuração;
- aliases comerciais compartilham o mesmo alvo físico, saldo e foto;
- fotos compatíveis de Kit de instalação servem somente para visualização e
  não alteram o alvo do item;
- consultas claras por quantidade, mínimo, situação, diferença para o mínimo,
  descrição e composição são determinísticas e não usam Gemini;
- IDs, links internos, estoque, mínimo, descrição, composição e mídia são
  resolvidos e validados pelo backend;
- o contexto de item é efêmero, não é persistido e permanece separado do
  contexto de Pedido;
- quando o usuário conta uma venda ("vendi um 2C"), a Assistente dá os parabéns
  e oferece a baixa com a prévia normal de saída; nada sai do estoque sem o
  botão de confirmação.

<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->
